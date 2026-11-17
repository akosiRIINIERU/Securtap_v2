from django.urls import path

from . import complaints, data, guest_views, guests, log_views, payments, views

urlpatterns = [
    path("health/", views.health),
    path("tuya-lock/", views.TuyaLockView.as_view()),
    path("tuya-usage/", views.TuyaUsageView.as_view()),
    path("guest-registration/", guests.GuestRegistrationView.as_view()),
    path("complaint/", complaints.ComplaintView.as_view()),
    path("form/properties/", guests.FormPropertiesView.as_view()),
    path("guests/checkout/", guest_views.GuestCheckoutView.as_view()),
    path("guests/cancel/", guest_views.GuestCancelView.as_view()),
    path("guests/refresh/", guest_views.GuestRefreshView.as_view()),
    path("payment-proof/", payments.PaymentProofView.as_view()),
    path("guests/<uuid:guest_id>/receipt/", payments.GuestReceiptView.as_view()),
    path("entry-logs/delete/", log_views.EntryLogDeleteView.as_view()),
    path("internal/guest-pins/", guest_views.GuestPinsDueView.as_view()),
    path("internal/sync-events/", views.SyncEventsView.as_view()),
    path("data/changes/", data.ChangesView.as_view()),
    path("data/<str:table>/", data.DataView.as_view()),
]
