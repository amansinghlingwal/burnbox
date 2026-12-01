"""Run the API: `python -m app` from /backend.

uvicorn's built-in access log is disabled because it logs full request paths
(including paste ids). SafeAccessLogMiddleware logs route templates instead.
"""

import logging
import os

import uvicorn

from .main import create_app

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

uvicorn.run(
    create_app(),
    host=os.environ.get("BURNBOX_HOST", "127.0.0.1"),
    port=int(os.environ.get("BURNBOX_PORT", "8000")),
    access_log=False,
)
