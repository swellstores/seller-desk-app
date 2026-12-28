<!doctype html>
<html>
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>A payment on order {{ order_number }} is disputed</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#14161f;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 24px;font-size:15px;font-weight:600;">{{ store.name | escape }}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;">A payment on order {{ order_number }} is disputed</h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:24px;">The shopper’s bank disputes {{ amount | currency: currency }}. Payments to this order’s sellers wait until it’s decided.{% if date_evidence_due %} Answer in Stripe by {{ date_evidence_due | date: '%B %-d' }}.{% endif %}</p>
                <p style="margin:8px 0 0;"><a href="https://dashboard.stripe.com/disputes" style="display:inline-block;padding:11px 20px;background-color:#14161f;color:#ffffff;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;border-radius:6px;">Open Stripe</a></p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
