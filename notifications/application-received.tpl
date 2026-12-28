<!doctype html>
<html>
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{ shop_name | escape }} wants to sell with you</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#14161f;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 24px;font-size:15px;font-weight:600;">{{ store.name | escape }}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;">{{ shop_name | escape }} wants to sell with you</h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:24px;">{{ contact_name | escape }} ({{ email | escape }}) sent an application.</p>
                <p style="margin:0 0 20px;padding:14px 16px;background-color:#f5f6f8;border-radius:6px;font-size:15px;line-height:24px;">{{ sells | escape | newline_to_br }}</p>
                <p style="margin:0 0 16px;font-size:15px;line-height:24px;">{% if website %}Website: <a href="{{ website | escape }}" style="color:#14161f;">{{ website | escape }}</a><br>{% endif %}{% if ships_from %}Ships from: {{ ships_from | escape }}<br>{% endif %}Country: {{ country | escape }}</p>
                {% if settings.sellers.auto_approve %}<p style="margin:0 0 16px;font-size:15px;line-height:24px;">Automatic approval is on, so their shop is already being set up.</p>{% endif %}
                <p style="margin:8px 0 0;"><a href="{{ app.admin_url }}" style="display:inline-block;padding:11px 20px;background-color:#14161f;color:#ffffff;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;border-radius:6px;">Review applications</a></p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
