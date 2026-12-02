"""The complaints feature was removed: drops the complaints table."""

from django.db import migrations


class Migration(migrations.Migration):

    dependencies = [
        ('locks', '0013_lockpasscode_delete_requested_at'),
    ]

    operations = [
        migrations.DeleteModel(name='Complaint'),
    ]
