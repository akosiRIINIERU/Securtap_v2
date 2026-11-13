from django.db import migrations


def three_years(apps, schema_editor):
    """Guest records are kept 3 years (36 months) as the standard policy."""
    AdminSettings = apps.get_model("locks", "AdminSettings")
    AdminSettings.objects.filter(guest_data_retention_months__lt=36).update(guest_data_retention_months=36)


class Migration(migrations.Migration):
    dependencies = [("locks", "0004_guest_pins_and_retention")]
    operations = [migrations.RunPython(three_years, migrations.RunPython.noop)]
