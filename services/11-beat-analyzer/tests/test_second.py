import numpy as np
import pytest

from beat import second


@pytest.mark.parametrize("raw,folded", [(60, 120), (40, 80), (170, 85), (200, 100), (120, 120), (80, 80), (160, 160), (320, 160)])
def test_fold_into_one_octave(raw, folded):
    assert second.fold_bpm(raw) == folded


@pytest.mark.parametrize("a,b,ok", [
    (120, 120.0, True),
    (120, 123.5, True),    # 2.9 percent
    (120, 124.0, False),   # 3.3 percent
    (120, 60, True),       # octave apart
    (85, 170, True),
    (120, 80, False),      # x1.5 is not an octave
    (93.67, 142.86, False),
])
def test_agree_after_octave_folding(a, b, ok):
    assert second.agree(a, b) is ok


def test_agree_is_none_without_two_numbers():
    assert second.agree(120, None) is None
    assert second.agree(None, 120) is None
    assert second.agree(0, 120) is None


def test_bpm_from_beats_uses_the_median_gap():
    beats = np.arange(0, 20, 0.5)  # 120 BPM
    beats[5] += 0.2                 # one bad beat does not move the median
    assert second.bpm_from_beats(beats) == 120.0
    assert second.bpm_from_beats(np.arange(0, 3, 0.5)) is None  # fewer than 8 beats
