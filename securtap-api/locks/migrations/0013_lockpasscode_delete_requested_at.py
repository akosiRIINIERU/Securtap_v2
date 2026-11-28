"""Tracks PINs whose deletion was sent to the lock but not yet confirmed (status "revoking")."""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('locks', '0012_remove_payments'),
    ]

    operations = [
        migrations.AddField(
            model_name='lockpasscode',
            name='delete_requested_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]
