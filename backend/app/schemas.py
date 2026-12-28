"""Request/response models. Validation errors must never echo user data."""

from __future__ import annotations

import base64
import binascii
import re

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator

IV_BYTES = 12
GCM_TAG_BYTES = 16
MIN_SALT_BYTES = 16
MAX_SALT_BYTES = 64
MAX_EXPIRES_SECONDS = 86_400
MAX_VIEWS = 100
# secrets.token_urlsafe(16) -> 128 random bits -> 22 base64url chars.
PASTE_ID_PATTERN = r"^[A-Za-z0-9_-]{22}$"

# Standard base64 or base64url, padding optional.
_B64_RE = re.compile(r"^[A-Za-z0-9+/_-]*={0,2}$")


def b64decode(value: str) -> bytes:
    """Decode standard base64 or base64url (padding optional). Raises ValueError
    with a message that does not include the input."""
    if not _B64_RE.fullmatch(value):
        raise ValueError("must be base64 or base64url")
    s = value.rstrip("=").replace("-", "+").replace("_", "/")
    if len(s) % 4 == 1:
        raise ValueError("must be base64 or base64url")
    try:
        return base64.b64decode(s + "=" * (-len(s) % 4), validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("must be base64 or base64url") from None


def b64url_encode(data: bytes) -> str:
    """Unpadded base64url, matching the frontend's base64urlEncode."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


class CreatePasteRequest(BaseModel):
    # extra="forbid": reject unknown fields, so a buggy client that tries to send
    # a key (or anything else) gets an error instead of the server storing it.
    model_config = ConfigDict(extra="forbid")

    ciphertext: StrictStr = Field(min_length=1)
    iv: StrictStr
    salt: StrictStr | None = None
    has_password: StrictBool
    expires_in_seconds: StrictInt = Field(ge=1, le=MAX_EXPIRES_SECONDS)
    max_views: StrictInt = Field(ge=1, le=MAX_VIEWS)

    @field_validator("ciphertext")
    @classmethod
    def _ciphertext(cls, v: str) -> str:
        if len(b64decode(v)) < GCM_TAG_BYTES:
            raise ValueError("too short to be AES-GCM ciphertext")
        return v

    @field_validator("iv")
    @classmethod
    def _iv(cls, v: str) -> str:
        if len(b64decode(v)) != IV_BYTES:
            raise ValueError(f"must decode to {IV_BYTES} bytes")
        return v

    @field_validator("salt")
    @classmethod
    def _salt(cls, v: str | None) -> str | None:
        if v is not None and not MIN_SALT_BYTES <= len(b64decode(v)) <= MAX_SALT_BYTES:
            raise ValueError(f"must decode to {MIN_SALT_BYTES}-{MAX_SALT_BYTES} bytes")
        return v

    @model_validator(mode="after")
    def _salt_matches_password(self) -> "CreatePasteRequest":
        if self.has_password and self.salt is None:
            raise ValueError("salt is required when has_password is true")
        if not self.has_password and self.salt is not None:
            raise ValueError("salt must be omitted when has_password is false")
        return self


class ReportRequest(BaseModel):
    """A link's id, never the link itself: that could carry the key."""
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(pattern=PASTE_ID_PATTERN)


class CreatePasteResponse(BaseModel):
    id: str
    # Returned once, never stored in plain text (only its SHA-256). It lets the
    # creator list and burn this paste. It is NOT an encryption key.
    owner_token: str


class OwnerPaste(BaseModel):
    """What an owner sees: metadata only, never ciphertext, IV or salt."""
    id: str
    created_at: str
    expires_at: str
    max_views: int
    views: int
    status: str  # active | burned | expired


class OwnerPastesResponse(BaseModel):
    pastes: list[OwnerPaste]


class PasteResponse(BaseModel):
    ciphertext: str
    iv: str
    salt: str | None
    has_password: bool
