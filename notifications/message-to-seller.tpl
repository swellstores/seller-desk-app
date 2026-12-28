<!doctype html>
<html>
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>{{ from_name | default: 'A shopper' | escape }} asks about {{ subject | escape }}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#14161f;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 24px;font-size:15px;font-weight:600;">{{ store.name | escape }}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;">{{ from_name | default: 'A shopper' | escape }} asks about {{ subject | escape }}</h1>
                <p style="margin:0 0 20px;padding:14px 16px;background-color:#f5f6f8;border-radius:6px;font-size:15px;line-height:24px;">{{ body | escape | newline_to_br }}</p>
                <p style="margin:0 0 16px;font-size:15px;line-height:24px;">Answer {{ from_name | default: 'them' | escape }} at {{ from_email | escape }}. Replies to this email go to {{ store.name | escape }}.</p>
                <p style="margin:8px 0 0;"><a href="mailto:{{ from_email | escape }}?subject={{ subject | url_encode | replace: '+', '%20' }}" style="display:inline-block;padding:11px 20px;background-color:#14161f;color:#ffffff;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;border-radius:6px;">Answer by email</a></p>
                {%- if store.support_email %}
                <p style="margin:24px 0 0;font-size:13px;line-height:20px;color:#667085;">Questions? Email <a href="mailto:{{ store.support_email }}" style="color:#667085;">{{ store.support_email }}</a>.</p>
                {%- endif %}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
