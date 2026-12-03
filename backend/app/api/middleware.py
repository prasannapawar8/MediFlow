"""Security headers on every response (pure ASGI, so streaming and file responses are untouched)."""

from __future__ import annotations

from typing import Final

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

BASE_HEADERS: Final = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}
HSTS: Final = "max-age=31536000; includeSubDomains"
CONTENT_SECURITY_POLICY: Final = (
    "default-src 'self'; script-src 'self' https://checkout.razorpay.com; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; "
    "connect-src 'self' https://*.razorpay.com; frame-src https://*.razorpay.com; "
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
)


class SecurityHeadersMiddleware:
    """Adds the contract's security headers; CSP only on HTML, HSTS only with secure cookies.

    ``csp_exempt_paths`` skips the CSP for pages that need CDN assets and inline scripts
    (the Swagger UI at /api/docs, which is off in production by default).
    """

    def __init__(
        self, app: ASGIApp, *, hsts: bool, csp_exempt_paths: frozenset[str] = frozenset()
    ) -> None:
        self.app = app
        self.hsts = hsts
        self.csp_exempt_paths = csp_exempt_paths

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in BASE_HEADERS.items():
                    headers.setdefault(name, value)
                if self.hsts:
                    headers.setdefault("Strict-Transport-Security", HSTS)
                is_html = headers.get("content-type", "").startswith("text/html")
                if is_html and scope["path"] not in self.csp_exempt_paths:
                    headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
            await send(message)

        await self.app(scope, receive, send_with_headers)
