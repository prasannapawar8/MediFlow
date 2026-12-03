"""Domain exceptions. Routers never raise HTTP errors for business rules; main.py maps these."""


class DomainError(Exception):
    status_code = 400
    headers: dict[str, str] | None = None

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class NotAuthenticatedError(DomainError):
    """No valid session, or wrong username/password."""

    status_code = 401


class PermissionDeniedError(DomainError):
    """Signed in (or identified) but not allowed: wrong role, inactive account, CSRF header."""

    status_code = 403


class ConflictError(DomainError):
    """The resource already exists (e.g. username taken)."""

    status_code = 409


class TooManyAttemptsError(DomainError):
    status_code = 429

    def __init__(self, message: str, retry_after: int) -> None:
        super().__init__(message)
        self.headers = {"Retry-After": str(retry_after)}


class NotFoundError(DomainError):
    status_code = 404


class InvalidTransitionError(DomainError):
    status_code = 409


class BusinessRuleError(DomainError):
    status_code = 400


class ServiceUnavailableError(DomainError):
    status_code = 503


class BadGatewayError(DomainError):
    """An upstream service (the payment gateway) failed or could not be reached."""

    status_code = 502
