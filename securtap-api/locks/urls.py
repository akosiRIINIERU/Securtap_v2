from django.urls import path

from . import guests, views

urlpatterns = [
    path("health/", views.health),
    path("tuya-lock/", views.TuyaLockView.as_view()),
    path("guest-registration/", guests.GuestRegistrationView.as_view()),
    path("internal/sync-events/", views.SyncEventsView.as_view()),
]
