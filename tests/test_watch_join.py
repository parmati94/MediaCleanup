"""Run in the image: python -m unittest discover -s tests"""
import os
import tempfile
import time
import unittest
from unittest import mock

from backend import main
from backend.api.plex import PlexAPI


def play(title, started, user=1, date=None):
    return {'media_type': 'movie', 'title': title, 'started': started, 'rating_key': started,
            'user_id': user, 'date': date or started}


def item(watch_map, title, plex_keys=frozenset(), clean_title=None):
    return main._catalog_item('movie', 1, title, 2008, 1, None, [], 0, 0, clean_title, watch_map,
                              plex_keys=plex_keys)


class WatchJoin(unittest.TestCase):
    def setUp(self):
        self.movies, self.shows = {}, {}

    def add(self, *rows):
        for r in rows:
            main._add_play(self.movies, self.shows, r)

    def test_plays_under_the_plex_title_count(self):
        self.add(play('Where the Light Is: John Mayer Live in Concert', 100),
                 play('Where the Light Is: John Mayer Live in Concert', 200))
        arr_title = 'Where the Light Is: John Mayer Live in Los Angeles'
        self.assertEqual(item(self.movies, arr_title)['play_count'], 0)
        keys = main._plex_title_keys(
            {'tmdb://20313': {'Where the Light Is: John Mayer Live in Concert'}}, tmdb=20313)
        joined = item(self.movies, arr_title, keys)
        self.assertEqual((joined['play_count'], joined['last_played']), (2, 200))

    def test_plays_under_both_titles_are_merged(self):
        self.add(play('The Accountant²', 100), play('The Accountant 2', 200), play('The Accountant 2', 300))
        keys = main._plex_title_keys({'tmdb://1': {'The Accountant 2'}}, tmdb=1)
        joined = item(self.movies, 'The Accountant²', keys)
        self.assertEqual((joined['play_count'], joined['last_played']), (3, 300))

    def test_one_play_under_several_keys_counts_once(self):
        # A year-suffixed title is stored under both "archer2009" and "archer".
        self.add(play('Archer (2009)', 100))
        joined = item(self.movies, 'Archer', main._sonarr_radarr_title_keys('Archer (2009)'), 'archer')
        self.assertEqual(joined['play_count'], 1)

    def test_lookup_uses_any_external_id(self):
        titles = {'imdb://tt1': {'Plex Name'}}
        self.assertIn('plexname', main._plex_title_keys(titles, tmdb=9, imdb='tt1'))
        self.assertEqual(main._plex_title_keys(titles, tmdb=9, imdb=None), set())

    def test_removal_record_uses_plex_title(self):
        self.add(play('Plex Name', 100))
        with mock.patch.dict(main._WATCH_CACHE, movie=self.movies), \
                mock.patch.dict(main._PLEX_CACHE, titles={'movie': {'tmdb://5': {'Plex Name'}}, 'show': {}}):
            seen = main.watch_for('movie', {'title': 'Radarr Name', 'tmdb_id': 5})
        self.assertEqual(seen['play_count'], 1)


class PlexTitleLoading(unittest.TestCase):
    def setUp(self):
        token = tempfile.NamedTemporaryFile('w', suffix='.token', delete=False)
        token.write('PLEX_TOKEN=abc\n')
        token.close()
        self.addCleanup(os.unlink, token.name)
        env = mock.patch.dict(os.environ, PLEX_URL='http://plex', PLEX_TOKEN_FILE=token.name)
        env.start()
        self.addCleanup(env.stop)
        cache = mock.patch.dict(main._PLEX_CACHE, loaded=0.0, titles=None)
        cache.start()
        self.addCleanup(cache.stop)

    def test_no_copy_and_plex_down_fails(self):
        with mock.patch.object(PlexAPI, 'get_titles_by_guid', side_effect=OSError('down')):
            with self.assertRaises(RuntimeError):
                main._load_plex_titles()

    def test_missing_settings_fail(self):
        with mock.patch.dict(os.environ, PLEX_URL=''):
            with self.assertRaises(RuntimeError):
                main._load_plex_titles()

    def test_plex_down_keeps_last_good_copy(self):
        good = {'movie': {'tmdb://1': {'A'}}, 'show': {}}
        main._PLEX_CACHE.update(titles=good, loaded=time.time() - main._PLEX_TTL_SECONDS - 1)
        with mock.patch.object(PlexAPI, 'get_titles_by_guid', side_effect=OSError('down')):
            self.assertIs(main._load_plex_titles(), good)

    def test_cached_copy_is_not_refetched(self):
        good = {'movie': {}, 'show': {}}
        main._PLEX_CACHE.update(titles=good, loaded=time.time())
        with mock.patch.object(PlexAPI, 'get_titles_by_guid') as fetch:
            self.assertIs(main._load_plex_titles(), good)
        fetch.assert_not_called()


class PlexResponse(unittest.TestCase):
    def test_a_failed_library_raises_and_token_stays_out_of_urls(self):
        api = PlexAPI('http://plex/', 'secret')
        listing = {'Metadata': [{'title': 'F1: The Movie', 'Guid': [{'id': 'tmdb://911430'}]},
                                {'title': 'Local only'}]}
        with mock.patch.object(api, '_get', side_effect=[
                {'Directory': [{'key': '1', 'type': 'movie'}, {'key': '9', 'type': 'artist'}]}, listing]):
            self.assertEqual(api.get_titles_by_guid()['movie'], {'tmdb://911430': {'F1: The Movie'}})
        with mock.patch.object(api, '_get', side_effect=[{'Directory': [{'key': '1', 'type': 'movie'}]}, OSError()]):
            with self.assertRaises(OSError):
                api.get_titles_by_guid()
        self.assertEqual(api.session.headers['X-Plex-Token'], 'secret')


if __name__ == '__main__':
    unittest.main()
