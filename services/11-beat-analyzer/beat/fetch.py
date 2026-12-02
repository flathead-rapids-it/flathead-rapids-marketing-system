"""Safe download of the preview file: https only, host allowlist, no redirects, size cap."""
from __future__ import annotations

import ipaddress
import os
import socket
import urllib.error
import urllib.parse
import urllib.request


class FetchError(Exception):
    """Plain-text reason, stored in audio_beat_grids.error."""


def _no_redirect_opener() -> urllib.request.OpenerDirector:
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **k):  # shortcut: refuse every redirect, even same-host ones.
            return None

    return urllib.request.build_opener(NoRedirect)


def _is_public(ip: str) -> bool:
    a = ipaddress.ip_address(ip)
    return not (a.is_private or a.is_loopback or a.is_link_local or a.is_multicast or a.is_reserved or a.is_unspecified)


def check_url(url: str, allowed_suffixes: list[str], resolver=socket.getaddrinfo) -> str:
    """Return the validated URL or raise FetchError. `resolver` is injectable for tests."""
    if not isinstance(url, str) or len(url) > 4096:
        raise FetchError("preview download failed: bad url")
    p = urllib.parse.urlsplit(url)
    host = (p.hostname or "").lower().rstrip(".")
    if p.scheme != "https" or not host or p.username or p.password:
        raise FetchError("preview download failed: url must be plain https")
    if p.port not in (None, 443):
        raise FetchError("preview download failed: port not allowed")
    try:
        ipaddress.ip_address(host)
        raise FetchError("preview download failed: ip address not allowed")
    except ValueError:
        pass
    if not any(host == s or host.endswith("." + s) for s in (x.lower().lstrip(".") for x in allowed_suffixes) if s):
        raise FetchError("preview download failed: host not allowed")
    try:
        infos = resolver(host, 443, type=socket.SOCK_STREAM)
    except OSError:
        raise FetchError("preview download failed: host did not resolve")
    ips = {i[4][0] for i in infos}
    if not ips or not all(_is_public(ip) for ip in ips):
        raise FetchError("preview download failed: host resolves to a private address")
    # shortcut: DNS is checked here and again by urllib, so a rebinding host could differ. Upgrade by
    # connecting to the checked IP with SNI set if the allowlist ever includes hosts we do not trust.
    return url


def download(url: str, dest: str, *, max_bytes: int, allowed_suffixes: list[str], opener=None,
             resolver=socket.getaddrinfo, timeout: float = 20.0) -> int:
    """Write the file to `dest`. The caller deletes `dest` in a finally block. Returns bytes written."""
    check_url(url, allowed_suffixes, resolver)
    opener = opener or _no_redirect_opener()
    try:
        resp = opener.open(urllib.request.Request(url, headers={"User-Agent": "frm-beat-analyzer/1"}), timeout=timeout)
    except (urllib.error.URLError, OSError, ValueError):
        raise FetchError("preview download failed")
    with resp:
        if getattr(resp, "status", 200) != 200:
            raise FetchError("preview download failed")
        try:
            declared = int(resp.headers.get("Content-Length") or 0)
        except ValueError:
            declared = 0
        if declared > max_bytes:
            raise FetchError("preview file too large")
        total = 0
        fd = os.open(dest, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "wb") as f:
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise FetchError("preview file too large")
                f.write(chunk)
    if total == 0:
        raise FetchError("preview download failed")
    return total
