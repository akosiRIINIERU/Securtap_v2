from django.core.management.base import BaseCommand

from locks.events import sync_all


class Command(BaseCommand):
    help = "Check Tuya for new lock events, battery and online status, and send notifications."

    def add_arguments(self, parser):
        parser.add_argument("--debug", action="store_true")

    def handle(self, *args, **options):
        result = sync_all(debug=options["debug"])
        self.stdout.write(str(result))
