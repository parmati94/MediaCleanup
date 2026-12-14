"""Run in the image: python -m unittest discover -s tests"""
import copy
import unittest

from backend.core import scenarios

DAY = 86400
NOW = 1_800_000_000
ALICE, BOB, GONE, OWNER = 101, 202, 303, 1


def iso(epoch):
    from datetime import datetime, timezone
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace('+00:00', 'Z')


def request(user, tvdb=None, tmdb=None, seasons=(), days_ago=200, status=5, name=None):
    return {'type': 'tv' if tvdb else 'movie', 'status': status, 'is4k': False,
            'createdAt': iso(NOW - days_ago * DAY),
            'requestedBy': {'id': user, 'plexId': user, 'displayName': name or f'user{user}'},
            'media': {'tvdbId': tvdb, 'tmdbId': tmdb},
            'seasons': [{'seasonNumber': n} for n in seasons]}


def series(sid=1, tvdb=500, title='Show', files=None, status='ended'):
    files = files or {1: 10}
    return {'id': sid, 'tvdbId': tvdb, 'title': title, 'cleanTitle': scenarios.clean(title), 'year': 2020,
            'status': status, 'statistics': {'sizeOnDisk': sum(files.values()) * 100},
            'seasons': [{'seasonNumber': n, 'statistics': {'episodeFileCount': c, 'sizeOnDisk': c * 100}}
                        for n, c in files.items()]}


def movie(mid=7, tmdb=900, title='Film', added_days_ago=200):
    return {'id': mid, 'tmdbId': tmdb, 'title': title, 'year': 2021, 'hasFile': True, 'sizeOnDisk': 5000,
            'movieFile': {'dateAdded': iso(NOW - added_days_ago * DAY)}}


def ep(user, season, episode, days_ago, pct=100, rk='55', title='Show'):
    return {'kind': 'episode', 'user': user, 'rk': rk, 'title': title, 'year': 2020, 'season': season,
            'episode': episode, 'date': NOW - days_ago * DAY, 'pct': pct, 'watched': 1 if pct >= 85 else 0}


def mv(user, days_ago, pct=100, rk='77', title='Film'):
    return {'kind': 'movie', 'user': user, 'rk': rk, 'title': title, 'year': 2021, 'season': None,
            'episode': None, 'date': NOW - days_ago * DAY, 'pct': pct, 'watched': 1 if pct >= 85 else 0}


KEYS = {'show_keys': {'55': {'tvdb://500'}}, 'movie_keys': {'77': {'tmdb://900'}}}


def run(requests, shows=(), movies=(), plays=(), active=(ALICE, BOB), settings=None, keys=KEYS,
        season_added=None, keywords=()):
    return scenarios.find_candidates(
        list(requests), list(shows), list(movies), season_added or {1: {1: NOW - 150 * DAY, 2: NOW - 150 * DAY}},
        list(plays), keys, active if isinstance(active, dict) else {u: {'movie', 'show'} for u in active}, OWNER, settings or scenarios.settings_from({}), NOW,
        protected_keywords=keywords)


def finished(user, season=1, days_ago=40, count=10):
    return [ep(user, season, e, days_ago) for e in range(1, count + 1)]


class RequesterFinished(unittest.TestCase):
    def test_finished_season_by_requester_only(self):
        out = run([request(ALICE, tvdb=500, seasons=[1])], [series()], plays=finished(ALICE))
        # Only season on disk, show ended -> whole series.
        self.assertEqual([(c['id'], c['rule']) for c in out], [('show:1', 'requester_finished')])

    def test_another_viewer_keeps_it(self):
        plays = finished(ALICE) + [ep(BOB, 1, 3, 20, pct=50)]
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1])], [series()], plays=plays), [])

    def test_accidental_click_by_someone_else_does_not_count(self):
        plays = finished(ALICE) + [ep(BOB, 1, 3, 20, pct=3)]
        self.assertEqual(len(run([request(ALICE, tvdb=500, seasons=[1])], [series()], plays=plays)), 1)

    def test_too_recent(self):
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1])], [series()],
                             plays=finished(ALICE, days_ago=10)), [])

    def test_not_finished(self):
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1])], [series()],
                             plays=finished(ALICE, count=6)), [])

    def test_two_requesters_both_must_finish(self):
        reqs = [request(ALICE, tvdb=500, seasons=[1]), request(BOB, tvdb=500, seasons=[1])]
        self.assertEqual(run(reqs, [series()], plays=finished(ALICE)), [])
        self.assertEqual(len(run(reqs, [series()], plays=finished(ALICE) + finished(BOB))), 1)

    def test_one_season_of_several(self):
        shows = [series(files={1: 10, 2: 10})]
        out = run([request(ALICE, tvdb=500, seasons=[1, 2])], shows, plays=finished(ALICE, 1) + [ep(ALICE, 2, 1, 40)])
        self.assertEqual([c['id'] for c in out], ['season:1:1'])
        self.assertEqual(out[0]['file_size'], 1000)

    def test_ongoing_show_keeps_series_for_active_requester(self):
        out = run([request(ALICE, tvdb=500, seasons=[1])], [series(status='continuing')], plays=finished(ALICE))
        self.assertEqual([c['id'] for c in out], ['season:1:1'])

    def test_season_not_requested_on_disk_blocks_whole_series(self):
        shows = [series(files={1: 10, 2: 10})]
        out = run([request(ALICE, tvdb=500, seasons=[1])], shows, plays=finished(ALICE))
        self.assertEqual([c['id'] for c in out], ['season:1:1'])

    def test_plays_join_by_title_when_rating_key_is_unknown(self):
        plays = [dict(p, rk='999') for p in finished(ALICE)]
        self.assertEqual(len(run([request(ALICE, tvdb=500, seasons=[1])], [series()], plays=plays)), 1)


class PlayMatching(unittest.TestCase):
    """Plays must reach the right show, or watched seasons look 'never started'."""

    def test_show_with_two_tvdb_ids_in_plex(self):
        # Plex lists tvdb://499 first; Sonarr knows the show as 500.
        keys = {'show_keys': {'55': {'tvdb://499', 'tvdb://500'}}, 'movie_keys': {}}
        out = run([request(ALICE, tvdb=500, seasons=[1])], [series()], plays=[ep(ALICE, 1, 1, 300)], keys=keys)
        self.assertEqual(out, [])

    def test_unmatched_plex_item_joins_on_title_without_year(self):
        # Plex never matched the show (no guids); Sonarr titles it "Show (2014)".
        plays = [ep(ALICE, 1, 1, 300, rk='999', title='Show')]
        out = run([request(ALICE, tvdb=500, seasons=[1])], [series(title='Show (2014)')], plays=plays)
        self.assertEqual(out, [])

    def test_title_without_year_does_not_guess_between_two_shows(self):
        shows = [series(title='Show (2014)'), series(sid=2, tvdb=600, title='Show (1975)')]
        plays = [ep(ALICE, 1, 1, 300, rk='999', title='Show')]
        out = run([request(ALICE, tvdb=500, seasons=[1])], shows, plays=plays)
        self.assertEqual([c['rule'] for c in out], ['never_started'])


class NeverStarted(unittest.TestCase):
    def test_nobody_played_it(self):
        out = run([request(ALICE, tvdb=500, seasons=[1])], [series()])
        self.assertEqual([(c['id'], c['rule']) for c in out], [('show:1', 'never_started')])

    def test_not_long_enough(self):
        out = run([request(ALICE, tvdb=500, seasons=[1], days_ago=30)], [series()],
                  season_added={1: {1: NOW - 30 * DAY}})
        self.assertEqual(out, [])

    def test_request_date_counts_when_later_than_files(self):
        out = run([request(ALICE, tvdb=500, seasons=[1], days_ago=20)], [series()])
        self.assertEqual(out, [])

    def test_movie(self):
        out = run([request(ALICE, tmdb=900)], movies=[movie()])
        self.assertEqual([(c['id'], c['rule']) for c in out], [('movie:7', 'never_started')])

    def test_requester_started_it(self):
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1])], [series()],
                             plays=[ep(ALICE, 1, 1, 100, pct=40)]), [])


class RequesterGone(unittest.TestCase):
    def test_gone_requester(self):
        out = run([request(GONE, tvdb=500, seasons=[1], days_ago=5)], [series()],
                  plays=[ep(GONE, 1, 1, 2)], season_added={1: {1: NOW - 5 * DAY}})
        self.assertEqual([(c['id'], c['rule']) for c in out], [('show:1', 'requester_gone')])

    def test_someone_else_watched(self):
        out = run([request(GONE, tvdb=500, seasons=[1])], [series()], plays=[ep(BOB, 1, 1, 2)])
        self.assertEqual(out, [])

    def test_owner_is_never_gone(self):
        out = run([request(OWNER, tvdb=500, seasons=[1], days_ago=5)], [series()],
                  season_added={1: {1: NOW - 5 * DAY}})
        self.assertEqual(out, [])

    def test_requester_without_plex_account_counts_as_present(self):
        r = request(GONE, tvdb=500, seasons=[1], days_ago=5)
        r['requestedBy']['plexId'] = None
        self.assertEqual(run([r], [series()], season_added={1: {1: NOW - 5 * DAY}}), [])

    def test_friend_with_no_libraries_is_gone(self):
        out = run([request(GONE, tmdb=900)], movies=[movie()], active={ALICE: {'movie', 'show'}, GONE: set()})
        self.assertEqual([c['rule'] for c in out], ['requester_gone'])

    def test_access_is_per_library(self):
        # Lost TV but kept Movies: the show request goes, the movie request stays.
        access = {ALICE: {'movie', 'show'}, GONE: {'movie'}}
        out = run([request(GONE, tvdb=500, seasons=[1]), request(GONE, tmdb=900)], [series()], [movie()],
                  plays=[ep(GONE, 1, 1, 300)] + [mv(GONE, 300)], active=access)
        # The movie request still has an active requester, who finished it.
        self.assertEqual(sorted((c['library_type'], c['rule']) for c in out),
                         [('movie', 'requester_finished'), ('show', 'requester_gone')])

    def test_rule_can_be_switched_off(self):
        settings = scenarios.settings_from({'scenarios': {'requester_gone': {'enabled': False}}})
        out = run([request(GONE, tvdb=500, seasons=[1], days_ago=5)], [series()], settings=settings,
                  season_added={1: {1: NOW - 5 * DAY}})
        self.assertEqual(out, [])


class ShowStillBeingWatched(unittest.TestCase):
    shows = [series(files={1: 10, 2: 10})]

    def test_binging_requester_keeps_next_season(self):
        # Alice requested S1+S2, is halfway through S1 right now: S2 is not "never started".
        out = run([request(ALICE, tvdb=500, seasons=[2])], self.shows, plays=[ep(ALICE, 1, 5, 3)])
        self.assertEqual(out, [])

    def test_stale_binge_does_not_protect(self):
        out = run([request(ALICE, tvdb=500, seasons=[2])], self.shows, plays=[ep(ALICE, 1, 5, 300)])
        self.assertEqual([(c['id'], c['rule']) for c in out], [('season:1:2', 'never_started')])

    def test_someone_else_on_an_earlier_season_keeps_finished_one(self):
        plays = finished(ALICE, 2, days_ago=90) + [ep(BOB, 1, 2, 5)]
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[2])], self.shows, plays=plays), [])

    def test_requester_moving_on_does_not_block_finished_season(self):
        plays = finished(ALICE, 1, days_ago=90) + [ep(ALICE, 2, 1, 2)]
        out = run([request(ALICE, tvdb=500, seasons=[1, 2])], self.shows, plays=plays)
        self.assertEqual([c['id'] for c in out], ['season:1:1'])


class Guards(unittest.TestCase):
    def test_keywords_toggle_defaults_on(self):
        self.assertTrue(scenarios.settings_from({})['apply_protected_keywords'])
        self.assertFalse(scenarios.settings_from({'scenarios': {'apply_protected_keywords': False}})['apply_protected_keywords'])

    def test_protected_keyword(self):
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1])], [series()], keywords=['show']), [])

    def test_pending_and_4k_requests_ignored(self):
        r4k = request(ALICE, tvdb=500, seasons=[1])
        r4k['is4k'] = True
        self.assertEqual(run([request(ALICE, tvdb=500, seasons=[1], status=1), r4k], [series()]), [])

    def test_mixed_rules_escalate(self):
        shows = [series(files={1: 10, 2: 10})]
        out = run([request(ALICE, tvdb=500, seasons=[1, 2])], shows, plays=finished(ALICE, 1, days_ago=90))
        self.assertEqual([(c['id'], c['rule'], c['seasons']) for c in out], [('show:1', 'mixed', [1, 2])])

    def test_defaults_are_not_shared(self):
        a = scenarios.settings_from({})
        a['never_started']['days_available'] = 1
        self.assertEqual(scenarios.settings_from({})['never_started']['days_available'],
                         copy.deepcopy(scenarios.DEFAULTS)['never_started']['days_available'])


if __name__ == '__main__':
    unittest.main()
