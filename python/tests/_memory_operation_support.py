from __future__ import annotations

import numpy as np


class _Embedding:
    dimension = 4

    def embed(self, text: str) -> np.ndarray:
        return np.array([float(len(text)), 1.0, 0.0, 0.0], dtype=np.float32)
