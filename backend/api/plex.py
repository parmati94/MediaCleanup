"""
Plex API client: maps external ids (TMDB/TVDB/IMDb) to the titles Plex uses.
"""
from typing import Dict, Set

import requests


class PlexAPI:
    """Read-only client for the Plex Media Server library endpoints."""

    def __init__(self, url: str, token: str):
        self.url = url.rstrip('/')
        self.session = requests.Session()
        # Sent as a header so the token can't end up in a logged URL or exception.
        self.session.headers.update({'X-Plex-Token': token, 'Accept': 'application/json'})

    def _get(self, path: str, **params) -> Dict:
        response = self.session.get(f"{self.url}{path}", params=params, timeout=60)
        response.raise_for_status()
        return response.json().get('MediaContainer') or {}

    def get_titles_by_guid(self) -> Dict[str, Dict[str, Set[str]]]:
        """Return {'movie': {guid: titles}, 'show': {guid: titles}} for every movie and
        show library, where guid looks like 'tmdb://123', 'tvdb://456' or 'imdb://tt789'.
        Raises if any library can't be read: a partial map would hide plays."""
        titles: Dict[str, Dict[str, Set[str]]] = {'movie': {}, 'show': {}}
        for section in self._get('/library/sections').get('Directory') or []:
            kind = section.get('type')
            if kind not in titles:
                continue
            listing = self._get(f"/library/sections/{section['key']}/all", includeGuids=1)
            for item in listing.get('Metadata') or []:
                for guid in item.get('Guid') or []:
                    if item.get('title') and guid.get('id'):
                        titles[kind].setdefault(guid['id'], set()).add(item['title'])
        return titles
