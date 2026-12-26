"""Privacy-preserving client IP hashing for the API edge."""

import ipaddress
from collections.abc import Mapping
from hashlib import sha256


def hash_client_ip(raw_ip: str, salt: str) -> str:
    """Return a deterministic SHA-256 digest of an IP address and secret salt."""
    return sha256(f"{raw_ip}:{salt}".encode()).hexdigest()


def extract_and_hash_client_ip(
    headers: Mapping[str, str],
    client_host: str | None,
    salt: str,
) -> str:
    """Hash the first forwarded client IP, falling back to the socket peer.

    The caller must provide headers received through a trusted reverse proxy that
    overwrites ``X-Forwarded-For``. The first address in that header represents the
    original client; malformed or absent values fall back to the ASGI socket peer.
    Raw addresses are used only transiently and are never logged or persisted here.
    """
    forwarded_for = next(
        (value for key, value in headers.items() if key.lower() == "x-forwarded-for"),
        None,
    )
    candidates = [forwarded_for.split(",", maxsplit=1)[0].strip()] if forwarded_for else []
    if client_host:
        candidates.append(client_host.strip())

    for candidate in candidates:
        if not candidate:
            continue
        try:
            canonical_ip = str(ipaddress.ip_address(candidate))
        except ValueError:
            continue
        return hash_client_ip(canonical_ip, salt)

    raise ValueError("No valid client IP address is available")
