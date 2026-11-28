# Tests never wait for Tuya between deleting a PIN and checking the lock (pins.delete_and_confirm).
from django.conf import settings

settings.PIN_DELETE_CONFIRM_DELAY = 0
