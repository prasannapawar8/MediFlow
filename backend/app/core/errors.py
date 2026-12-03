"""Domain exceptions. Routers never raise HTTP errors for business rules; main.py maps these."""


class DomainError(Exception):
    status_code = 400

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class NotFoundError(DomainError):
    status_code = 404


class InvalidTransitionError(DomainError):
    status_code = 409


class BusinessRuleError(DomainError):
    status_code = 400


class ServiceUnavailableError(DomainError):
    status_code = 503
