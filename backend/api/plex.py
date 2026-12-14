"""
Plex API client: maps external ids (TMDB/TVDB/IMDb) to the titles Plex uses,
and Plex rating keys back to those ids.
"""
import xml.etree.ElementTree as ET
from typing import Dict, Optional, Set

import requests

PLEX_TV = 'https://plex.tv'


class PlexAPI:
    """Client for the Plex Media Server library endpoints (plus the plex.tv
    friends list, which the server's owner token can read)."""

    def __init__(self, url: str, token: str):
        self.url = url.rstrip('/')
        self.session = requests.Session()
        # Sent as a header so the token can't end up in a logged URL or exception.
        self.session.headers.update({'X-Plex-Token': token, 'Accept': 'application/json',
                                     'X-Plex-Client-Identifier': 'mediacleanup', 'X-Plex-Product': 'MediaCleanup'})

    def _get(self, path: str, **params) -> Dict:
        response = self.session.get(f"{self.url}{path}", params=params, timeout=60)
        response.raise_for_status()
        return response.json().get('MediaContainer') or {}

    def get_titles_by_guid(self) -> Dict[str, Dict]:
        """Return {'movie': {guid: titles}, 'show': {guid: titles},
        'movie_keys': {rating_key: guids}, 'show_keys': {rating_key: guids}} for every
        movie and show library, where guid looks like 'tmdb://123', 'tvdb://456' or
        'imdb://tt789'. Raises if any library can't be read: a partial map would hide plays."""
        titles: Dict[str, Dict] = {'movie': {}, 'show': {}, 'movie_keys': {}, 'show_keys': {}}
        for section in self._get('/library/sections').get('Directory') or []:
            kind = section.get('type')
            if kind not in ('movie', 'show'):
                continue
            listing = self._get(f"/library/sections/{section['key']}/all", includeGuids=1)
            for item in listing.get('Metadata') or []:
                guids = {g['id'] for g in item.get('Guid') or [] if g.get('id')}
                if item.get('ratingKey') and guids:
                    titles[f'{kind}_keys'][str(item['ratingKey'])] = guids
                for guid in guids:
                    if item.get('title'):
                        titles[kind].setdefault(guid, set()).add(item['title'])
        return titles

    def get_sections(self) -> Dict[str, Dict]:
        """{section key: {'type', 'locations': [paths]}} for every library."""
        out = {}
        for section in self._get('/library/sections').get('Directory') or []:
            out[str(section['key'])] = {'type': section.get('type'),
                                        'locations': [loc.get('path') for loc in section.get('Location') or []]}
        return out

    def scan_path(self, path: str) -> bool:
        """Ask Plex to rescan the library folder that contains `path`, so deleted
        files drop out. Returns False if no library covers the path."""
        for key, section in self.get_sections().items():
            if any(loc and path.startswith(loc.rstrip('/') + '/') for loc in section['locations']):
                response = self.session.get(f"{self.url}/library/sections/{key}/refresh",
                                            params={'path': path}, timeout=30)
                response.raise_for_status()
                return True
        return False

    def get_library_access(self) -> Dict[int, Set[str]]:
        """{Plex user id: library types they can see on this server, e.g. {'movie', 'show'}}
        for everyone it's shared with. Users missing here have no access at all;
        pending invites aren't included. Read from plex.tv's per-library share list,
        so a friend with every library un-shared has no access."""
        identity = self.session.get(f"{self.url}/identity", timeout=30)
        identity.raise_for_status()
        machine = identity.json()['MediaContainer']['machineIdentifier']
        response = self.session.get(f"{PLEX_TV}/api/servers/{machine}/shared_servers", timeout=30,
                                    headers={'Accept': 'application/xml'})
        response.raise_for_status()
        # Each entry also carries the user's access token: only the library flags are kept.
        access: Dict[int, Set[str]] = {}
        for share in ET.fromstring(response.content).iter('SharedServer'):
            if not share.get('userID') or not share.get('acceptedAt') or share.get('acceptedAt') == '0':
                continue
            types = {s.get('type') for s in share.findall('Section') if s.get('shared') == '1' and s.get('type')}
            if types:
                access[int(share.get('userID'))] = types
        return access

    def get_owner_id(self) -> Optional[int]:
        response = self.session.get(f"{PLEX_TV}/api/v2/user", timeout=30)
        response.raise_for_status()
        return response.json().get('id')
