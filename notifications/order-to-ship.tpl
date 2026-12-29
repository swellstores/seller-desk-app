<!doctype html>
<html>
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>You have a new order</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#14161f;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 24px;font-size:15px;font-weight:600;">{{ store.name | escape }}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;">You have a new order</h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:24px;">Order {{ number }} is ready to ship. Please send it by <strong>{{ ship_by | date: '%A, %B %-d' }}</strong>.</p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">{%- for line in lines %}
                  {%- assign left = line.quantity | minus: line.canceled | minus: line.shipped %}
                  {%- if line.ships and left > 0 %}
                  <tr>
                    <td width="56" valign="top" style="padding:10px 12px 10px 0;border-top:1px solid #e4e6eb;">{% if line.image %}<img src="{{ line.image }}" width="44" height="44" alt="" style="display:block;border-radius:4px;object-fit:cover;">{% endif %}</td>
                    <td style="padding:10px 0;border-top:1px solid #e4e6eb;font-size:14px;line-height:20px;">{{ line.name | escape }}{% if line.variant %}<br><span style="color:#667085;">{{ line.variant | escape }}</span>{% endif %}{% if line.sku %}<br><span style="color:#667085;">{{ line.sku | escape }}</span>{% endif %}</td>
                    <td align="right" valign="top" style="padding:10px 0;border-top:1px solid #e4e6eb;font-size:14px;line-height:20px;white-space:nowrap;">&times; {{ left }}</td>
                  </tr>
                  {%- endif %}
                  {%- endfor %}</table>
                <p style="margin:0 0 20px;font-size:15px;line-height:22px;"><strong>Ship to</strong><br>{{ buyer.name | escape }}<br>{{ buyer.address1 | escape }}{% if buyer.address2 %}<br>{{ buyer.address2 | escape }}{% endif %}<br>{{ buyer.city | escape }}{% if buyer.state %}, {{ buyer.state | escape }}{% endif %} {{ buyer.zip | escape }}<br>{{ buyer.country | escape }}{% if buyer.phone %}<br>{{ buyer.phone | escape }}{% endif %}</p>
                {% if buyer.note %}<p style="margin:0 0 20px;padding:14px 16px;background-color:#f5f6f8;border-radius:6px;font-size:15px;line-height:24px;">{{ buyer.note | escape | newline_to_br }}</p>{% endif %}
                <p style="margin:8px 0 0;"><a href="{{ seller.storefront_url | default: store.url }}/seller#/orders/{{ id }}" style="display:inline-block;padding:11px 20px;background-color:#14161f;color:#ffffff;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;border-radius:6px;">Open the order</a></p>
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
