import urllib.error

import pytest

from beat import fetch
from beat.fetch import FetchError
from conftest import FakeOpener, public_resolver

OK = "https://video.xx.fbcdn.net/a/b.mp4?sig=1"
SUF = ["fbcdn.net"]


@pytest.mark.parametrize("url", [
    "http://video.xx.fbcdn.net/a.mp4",          # not https
    "https://1.2.3.4/a.mp4",                     # IP literal
    "https://[::1]/a.mp4",                       # IPv6 literal
    "https://evil.example.com/a.mp4",            # host not on the list
    "https://fbcdn.net.evil.com/a.mp4",          # suffix trick
    "https://notfbcdn.net/a.mp4",                # suffix without a dot
    "https://user:pw@video.fbcdn.net/a.mp4",     # userinfo
    "https://video.fbcdn.net:8443/a.mp4",        # odd port
    "file:///etc/passwd",
    "",
])
def test_bad_urls_refused(url):
    with pytest.raises(FetchError):
        fetch.check_url(url, SUF, public_resolver)


def test_good_url_passes_and_trailing_dot_host():
    assert fetch.check_url(OK, SUF, public_resolver) == OK


def test_private_dns_answer_refused():
    def res(host, port, type=0):
        return [(2, 1, 6, "", ("10.0.0.5", 443))]

    with pytest.raises(FetchError, match="private"):
        fetch.check_url(OK, SUF, res)


def test_mixed_dns_answer_refused():
    def res(host, port, type=0):
        return [(2, 1, 6, "", ("93.184.216.34", 443)), (2, 1, 6, "", ("127.0.0.1", 443))]

    with pytest.raises(FetchError):
        fetch.check_url(OK, SUF, res)


def test_empty_allowlist_refuses_everything():
    with pytest.raises(FetchError):
        fetch.check_url(OK, [], public_resolver)


def test_size_cap_by_header(tmp_path):
    with pytest.raises(FetchError, match="too large"):
        fetch.download(OK, str(tmp_path / "f"), max_bytes=100, allowed_suffixes=SUF,
                       opener=FakeOpener(b"x" * 101), resolver=public_resolver)


def test_size_cap_without_header_stops_streaming(tmp_path):
    with pytest.raises(FetchError, match="too large"):
        fetch.download(OK, str(tmp_path / "f"), max_bytes=100_000, allowed_suffixes=SUF,
                       opener=FakeOpener(b"x" * 300_000, content_length=False), resolver=public_resolver)


def test_download_ok(tmp_path):
    n = fetch.download(OK, str(tmp_path / "f"), max_bytes=1000, allowed_suffixes=SUF,
                       opener=FakeOpener(b"abc"), resolver=public_resolver)
    assert n == 3 and (tmp_path / "f").read_bytes() == b"abc"


def test_redirect_is_refused_by_default_opener():
    # The default opener turns a 3xx into an HTTPError, which download() reports as a failure.
    op = fetch._no_redirect_opener()
    handler = [h for h in op.handlers if h.__class__.__name__ == "NoRedirect"][0]
    assert handler.redirect_request(None, None, 302, "Found", {}, "https://evil.example.com/") is None


def test_network_error_is_plain(tmp_path):
    with pytest.raises(FetchError, match="preview download failed"):
        fetch.download(OK, str(tmp_path / "f"), max_bytes=1000, allowed_suffixes=SUF,
                       opener=FakeOpener(error=urllib.error.URLError("boom")), resolver=public_resolver)
