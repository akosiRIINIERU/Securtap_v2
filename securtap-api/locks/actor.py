"""Who is doing this? Every activity records the admin who caused it.

The sign-in check (accounts/authentication.py) remembers the signed-in admin for the
current request. ActivityLog.save() then stamps actor_id / actor_name by itself, so every
action from the app (PINs, lock / unlock, check-in, check-out, cancel, removals) shows
"by <name>" without each place having to pass it along. Automatic jobs (the every-minute
sync, the forms) have no actor and show no name.
"""
import contextvars

_current = contextvars.ContextVar("securtap_actor", default=None)


def set_actor(user):
    _current.set(user)


def current():
    return _current.get()


def display_name(user):
    if user is None:
        return None
    return (getattr(user, "full_name", "") or "").strip() or user.email.split("@")[0]


class ActorMiddleware:
    """Clears the actor at the start of every request (threads are reused)."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        token = _current.set(None)
        try:
            return self.get_response(request)
        finally:
            _current.reset(token)
