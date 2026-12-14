"""
Overseerr / Seerr API client: who requested what, and resetting availability
after a removal so the item can be requested again.
"""
from typing import Any, Dict, List

import requests

# Request status: 1 pending, 2 approved, 3 declined, 4 failed, 5 completed.
LIVE_REQUEST_STATUSES = (2, 5)


class OverseerrAPI:
    def __init__(self, url: str, api_key: str):
        self.url = url.rstrip('/')
        self.session = requests.Session()
        self.session.headers.update({'X-Api-Key': api_key, 'Accept': 'application/json'})

    def _request(self, method: str, path: str, timeout: int = 30, **kwargs) -> Any:
        response = self.session.request(method, f"{self.url}/api/v1/{path}", timeout=timeout, **kwargs)
        response.raise_for_status()
        return response.json() if response.content else None

    def status(self) -> Dict[str, Any]:
        return self._request('GET', 'status')

    def get_requests(self, page_size: int = 100) -> List[Dict[str, Any]]:
        """Every request, all statuses, newest first."""
        out: List[Dict[str, Any]] = []
        skip = 0
        while True:
            data = self._request('GET', 'request', params={'take': page_size, 'skip': skip,
                                                          'filter': 'all', 'sort': 'added'})
            results = (data or {}).get('results') or []
            out.extend(results)
            pages = ((data or {}).get('pageInfo') or {}).get('pages') or 0
            skip += page_size
            if not results or skip >= pages * page_size:
                return out

    def run_job(self, job_id: str) -> None:
        """Start one of Seerr's scheduled jobs now (e.g. 'availability-sync')."""
        self._request('POST', f'settings/jobs/{job_id}/run')
