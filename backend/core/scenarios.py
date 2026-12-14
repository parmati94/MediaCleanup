"""
Request-based cleanup scenarios.

Joins Overseerr/Seerr requests (who asked for which movie / which seasons) with
Tautulli's per-user, per-episode play log to find things that only existed for
one person who is done with them:

  requester_finished  every requester (still on the server) watched it, nobody
                      else played any of it, and the last play was N+ days ago
  never_started       nobody has played any of it N+ days after it arrived
  requester_gone      everyone who requested it has lost Plex access, and nobody
                      else played any of it

TV is judged one season at a time. When every season of a show that has files
qualifies, the whole series is removed instead (so Sonarr stops fetching new
seasons) - except for an ongoing show whose requester is still watching it.

Everything here is pure: callers fetch the data and pass it in.
"""
import re
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Set

from backend.api.overseerr import LIVE_REQUEST_STATUSES

DEFAULTS: Dict[str, Any] = {
    'requester_finished': {'enabled': True, 'finished_pct': 80, 'days_since_last_play': 30},
    'never_started': {'enabled': True, 'days_available': 75},
    'requester_gone': {'enabled': True},
    # A play shorter than this (percent of the episode/movie) isn't "watching it" -
    # it's someone clicking in by accident.
    'min_play_pct': 10,
    # An episode or movie counts as watched from this far in.
    'watched_pct': 80,
    # Leave a season alone while someone is still working through the show: anyone
    # who played any of it this recently (and isn't done with this season) blocks it.
    'active_show_days': 60,
    # Skip titles matching the protected keywords from the title filters.
    'apply_protected_keywords': True,
}

RULE_ORDER = ('requester_gone', 'requester_finished', 'never_started')
DAY = 86400


def settings_from(config: Dict[str, Any]) -> Dict[str, Any]:
    """The scenarios block of the config, with defaults filled in."""
    saved = (config or {}).get('scenarios') or {}
    out = {}
    for key, default in DEFAULTS.items():
        if isinstance(default, dict):
            out[key] = {**default, **(saved.get(key) or {})}
        else:
            out[key] = saved.get(key, default)
    return out


def iso_epoch(value: Optional[str]) -> Optional[int]:
    if not value:
        return None
    try:
        return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())
    except (ValueError, TypeError):
        return None


def clean(title: str) -> str:
    return re.sub(r'[^a-z0-9]', '', (title or '').lower())


def _guid_ids(guids: Iterable[str], scheme: str) -> Set[int]:
    """Every id of one scheme: Plex can list two (e.g. a show with two TVDB entries)."""
    out = set()
    for g in guids or ():
        if g.startswith(f'{scheme}://'):
            try:
                out.add(int(g.split('://', 1)[1]))
            except ValueError:
                pass
    return out


_YEAR_SUFFIX = re.compile(r'\s*\(\d{4}\)\s*$')


def _num(v, default=0):
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def compact_play(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The fields of a Tautulli history row that the scenarios need."""
    kind = row.get('media_type')
    if kind not in ('movie', 'episode'):
        return None
    return {
        'kind': kind,
        'user': _num(row.get('user_id'), None),
        'rk': str(row.get('grandparent_rating_key') if kind == 'episode' else row.get('rating_key') or ''),
        'title': row.get('grandparent_title') if kind == 'episode' else (row.get('title') or row.get('full_title')),
        'year': _num(row.get('year'), None),
        'season': _num(row.get('parent_media_index'), None) if kind == 'episode' else None,
        'episode': _num(row.get('media_index'), None) if kind == 'episode' else None,
        'date': _num(row.get('date')),
        'pct': _num(row.get('percent_complete')),
        'watched': float(row.get('watched_status') or 0),
    }


class _Target:
    """One requested movie or season and who asked for it."""

    def __init__(self):
        self.requesters: Set[Any] = set()     # Plex user ids (or ('seerr', id) when unknown)
        self.names: Dict[Any, str] = {}
        self.requested_at: Optional[int] = None

    def add(self, request: Dict[str, Any]) -> None:
        user = request.get('requestedBy') or {}
        who = user.get('plexId') or ('seerr', user.get('id'))
        self.requesters.add(who)
        self.names[who] = user.get('displayName') or user.get('plexUsername') or user.get('email') or 'someone'
        when = iso_epoch(request.get('createdAt'))
        if when and (self.requested_at is None or when < self.requested_at):
            self.requested_at = when


def _ago(now: int, epoch: Optional[int]) -> str:
    if not epoch:
        return 'never'
    d = max(0, (now - epoch) // DAY)
    return 'today' if d == 0 else f'{d}d ago'


def judge(target: _Target, plays: List[Dict[str, Any]], unit_count: int, available_at: Optional[int],
          access: Dict[int, Set[str]], owner_id: Optional[int], settings: Dict[str, Any], now: int,
          unit: str, show_plays: Iterable[Dict[str, Any]] = ()) -> Optional[Dict[str, Any]]:
    """Decide whether one requested movie/season qualifies. `unit_count` is the
    number of episodes on disk (1 for a movie); `show_plays` are the plays of every
    season of the show (for seasons). Returns {rule, reason, ...} or None."""
    min_pct, watched_pct = settings['min_play_pct'], settings['watched_pct']
    real = [p for p in plays if p['pct'] >= min_pct or p['watched'] >= 1]
    viewers = {p['user'] for p in real}
    others = viewers - target.requesters
    last_play = max((p['date'] for p in real), default=None) or None
    # Who has been watching any season of this show lately (they may be on their way here).
    recent = now - settings['active_show_days'] * DAY
    show_watchers = {p['user'] for p in show_plays
                     if p['date'] >= recent and (p['pct'] >= min_pct or p['watched'] >= 1)}

    library = 'movie' if unit == 'movie' else 'show'

    def active(u) -> bool:
        # Still able to see the library this is in. Requesters Seerr can't tie to a
        # Plex account are assumed to still have access.
        return not isinstance(u, int) or u == owner_id or library in access.get(u, ())

    active_req = {u for u in target.requesters if active(u)}
    info = {'last_played': last_play, 'viewers': len(viewers), 'available_at': available_at}

    if others:
        return None

    if show_watchers - target.requesters:
        return None

    rule = settings['requester_gone']
    if rule['enabled'] and target.requesters and not active_req:
        n = len(real)
        return {**info, 'rule': 'requester_gone',
                'reason': f"no library access · {n} play{'' if n == 1 else 's'}"}

    rule = settings['requester_finished']
    if rule['enabled'] and active_req and last_play and now - last_play >= rule['days_since_last_play'] * DAY:
        def done(u) -> int:
            if unit == 'movie':
                return int(any(p['user'] == u and (p['pct'] >= watched_pct or p['watched'] >= 1) for p in plays))
            return len({p['episode'] for p in plays
                        if p['user'] == u and (p['pct'] >= watched_pct or p['watched'] >= 1)})
        if unit_count and all(done(u) * 100 >= rule['finished_pct'] * unit_count for u in active_req):
            what = 'watched' if unit == 'movie' else f"{min(done(u) for u in active_req)}/{unit_count} eps"
            return {**info, 'rule': 'requester_finished',
                    'reason': f"{what} · last play {_ago(now, last_play)}"}

    rule = settings['never_started']
    if rule['enabled'] and not viewers and not show_watchers:
        since = max(filter(None, (available_at, target.requested_at)), default=None)
        if since and now - since >= rule['days_available'] * DAY:
            return {**info, 'rule': 'never_started',
                    'reason': f"0 plays · {(now - since) // DAY}d available"}
    return None


def _series_reason(seasons: List[Dict[str, Any]], rules: Set[str], now: int) -> str:
    """One line for a whole-series removal (per-season reasons go in 'details')."""
    n = len(seasons)
    count = f"{n} season{'' if n == 1 else 's'}"
    last = max(filter(None, (c['last_played'] for c in seasons)), default=None)
    if rules == {'requester_finished'}:
        return f"{n}/{n} seasons · last play {_ago(now, last)}"
    if rules == {'never_started'}:
        return f"0 plays · {count}"
    if rules == {'requester_gone'}:
        return f"no library access · {count}"
    labels = {'requester_finished': 'finished', 'never_started': 'never started', 'requester_gone': 'requester left'}
    return ' · '.join(f"S{c['season']} {labels[c['rule']]}" for c in seasons)


def _protected(title: str, keywords: Iterable[str]) -> bool:
    low = (title or '').lower()
    return any(k and k.lower() in low for k in keywords or ())


def find_candidates(requests: List[Dict[str, Any]], series: List[Dict[str, Any]], movies: List[Dict[str, Any]],
                    season_added: Dict[int, Dict[int, int]], plays: List[Dict[str, Any]],
                    plex_keys: Dict[str, Dict[str, Set[str]]], access: Dict[int, Set[str]],
                    owner_id: Optional[int], settings: Dict[str, Any], now: int,
                    protected_keywords: Iterable[str] = (),
                    poster=lambda images: None) -> List[Dict[str, Any]]:
    """Removal candidates for every enabled scenario.

    season_added: {sonarr series id: {season number: epoch of its earliest file}}
    plex_keys:    {'movie_keys': {rating_key: guids}, 'show_keys': {...}} from PlexAPI
    """
    series_by_tvdb = {s['tvdbId']: s for s in series if s.get('tvdbId')}
    movies_by_tmdb = {m['tmdbId']: m for m in movies if m.get('tmdbId')}

    # --- who requested what ---
    season_targets: Dict[tuple, _Target] = {}
    movie_targets: Dict[int, _Target] = {}
    for r in requests:
        if r.get('status') not in LIVE_REQUEST_STATUSES or r.get('is4k'):
            continue
        media = r.get('media') or {}
        if r.get('type') == 'movie' and media.get('tmdbId') in movies_by_tmdb:
            movie_targets.setdefault(media['tmdbId'], _Target()).add(r)
        elif r.get('type') == 'tv' and media.get('tvdbId') in series_by_tvdb:
            for s in r.get('seasons') or []:
                if s.get('seasonNumber'):
                    season_targets.setdefault((media['tvdbId'], s['seasonNumber']), _Target()).add(r)

    # --- plays, by movie / (show, season) ---
    # Plex rating key -> the library ids it stands for, kept to ids Sonarr/Radarr know.
    known_tvdb = {s.get('tvdbId') for s in series if s.get('tvdbId')}
    known_tmdb = {m.get('tmdbId') for m in movies if m.get('tmdbId')}
    show_key_ids = {rk: _guid_ids(g, 'tvdb') & known_tvdb for rk, g in (plex_keys.get('show_keys') or {}).items()}
    movie_key_ids = {rk: _guid_ids(g, 'tmdb') & known_tmdb for rk, g in (plex_keys.get('movie_keys') or {}).items()}
    # Fallback for plays Plex can't tie to an id: items re-added under a new rating
    # key, or never matched. Exact titles first, then titles without a "(2014)" suffix.
    show_titles: Dict[str, Optional[int]] = {}
    loose_titles: Dict[str, Optional[int]] = {}
    for s in series:
        tvdb = s.get('tvdbId')
        for table, keys in ((show_titles, {clean(s.get('title')), s.get('cleanTitle')}),
                            (loose_titles, {clean(_YEAR_SUFFIX.sub('', s.get('title') or ''))})):
            for k in keys:
                if k:
                    # Two shows with the same title: don't guess.
                    table[k] = tvdb if table.get(k, tvdb) == tvdb else None
    movie_titles = {(clean(m.get('title')), m.get('year')): m['tmdbId'] for m in movies if m.get('tmdbId')}

    def show_ids(p) -> Set[int]:
        ids = show_key_ids.get(p['rk'])
        if ids:
            return ids
        t = clean(p['title'])
        tvdb = show_titles[t] if t in show_titles else loose_titles.get(clean(_YEAR_SUFFIX.sub('', p['title'] or '')))
        return {tvdb} if tvdb else set()

    show_plays: Dict[tuple, List[Dict[str, Any]]] = {}
    all_show_plays: Dict[int, List[Dict[str, Any]]] = {}
    movie_plays: Dict[int, List[Dict[str, Any]]] = {}
    for p in plays:
        if p['kind'] == 'episode':
            if p['season'] is None:
                continue
            for tvdb in show_ids(p):
                show_plays.setdefault((tvdb, p['season']), []).append(p)
                all_show_plays.setdefault(tvdb, []).append(p)
        else:
            ids = movie_key_ids.get(p['rk']) or {movie_titles.get((clean(p['title']), p['year']))} - {None}
            for tmdb in ids:
                movie_plays.setdefault(tmdb, []).append(p)

    out: List[Dict[str, Any]] = []

    # --- movies ---
    for tmdb, target in movie_targets.items():
        m = movies_by_tmdb[tmdb]
        if not m.get('hasFile') or _protected(m.get('title'), protected_keywords):
            continue
        added = iso_epoch((m.get('movieFile') or {}).get('dateAdded'))
        verdict = judge(target, movie_plays.get(tmdb, []), 1, added, access, owner_id, settings, now, 'movie')
        if verdict:
            out.append({**verdict, 'id': f"movie:{m['id']}", 'library_type': 'movie', 'arr_id': m['id'],
                        'title': m.get('title') or '', 'year': m.get('year'), 'season': None,
                        'file_size': m.get('sizeOnDisk') or 0, 'poster': poster(m.get('images')),
                        'requesters': sorted(set(target.names.values()), key=str.lower),
                        'requested_at': target.requested_at})

    # --- seasons ---
    by_series: Dict[int, List[Dict[str, Any]]] = {}
    for (tvdb, n), target in season_targets.items():
        s = series_by_tvdb[tvdb]
        stats = next((x.get('statistics') or {} for x in s.get('seasons') or [] if x.get('seasonNumber') == n), {})
        files = stats.get('episodeFileCount') or 0
        if not files or _protected(s.get('title'), protected_keywords):
            continue
        verdict = judge(target, show_plays.get((tvdb, n), []), files, (season_added.get(s['id']) or {}).get(n),
                        access, owner_id, settings, now, 'season', all_show_plays.get(tvdb, ()))
        if verdict:
            by_series.setdefault(s['id'], []).append({
                **verdict, 'id': f"season:{s['id']}:{n}", 'library_type': 'season', 'arr_id': s['id'],
                'title': s.get('title') or '', 'year': s.get('year'), 'season': n,
                'file_size': stats.get('sizeOnDisk') or 0, 'poster': poster(s.get('images')),
                'requesters': sorted(set(target.names.values()), key=str.lower),
                'requested_at': target.requested_at})

    for sid, seasons in by_series.items():
        s = next(x for x in series if x['id'] == sid)
        with_files = {x['seasonNumber'] for x in s.get('seasons') or []
                      if (x.get('statistics') or {}).get('episodeFileCount')}
        qualifying = {c['season'] for c in seasons}
        keep_series = s.get('status') == 'continuing' and any(c['rule'] == 'requester_finished' for c in seasons)
        if with_files and with_files <= qualifying and not keep_series:
            seasons.sort(key=lambda c: c['season'])
            rules = {c['rule'] for c in seasons}
            out.append({
                'id': f"show:{sid}", 'library_type': 'show', 'arr_id': sid,
                'title': s.get('title') or '', 'year': s.get('year'), 'season': None,
                'seasons': [c['season'] for c in seasons],
                'file_size': (s.get('statistics') or {}).get('sizeOnDisk') or sum(c['file_size'] for c in seasons),
                'poster': seasons[0]['poster'],
                'rule': next(iter(rules)) if len(rules) == 1 else 'mixed',
                'reason': _series_reason(seasons, rules, now),
                'details': [f"S{c['season']}: {c['reason']}" for c in seasons],
                'requesters': sorted({n for c in seasons for n in c['requesters']}, key=str.lower),
                'requested_at': min(filter(None, (c['requested_at'] for c in seasons)), default=None),
                'last_played': max(filter(None, (c['last_played'] for c in seasons)), default=None),
                'viewers': max(c['viewers'] for c in seasons),
                'available_at': min(filter(None, (c['available_at'] for c in seasons)), default=None),
            })
        else:
            out.extend(seasons)

    out.sort(key=lambda c: c['file_size'] or 0, reverse=True)
    return out
