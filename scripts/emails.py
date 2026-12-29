#!/usr/bin/env python3
"""Writes notifications/*.json and *.tpl: every email in one layout. Edit the emails here, then run it from the app's folder."""
import json, os

# the storefront the seller runs their shop on: the store's main one (store.url) can be another. From the seller's own record
# or their application, and from the records that link to the seller.
SHOP_AREA = "{{ storefront_url | default: store.url }}/seller"
SELLER = "{{ seller.storefront_url | default: store.url }}/seller"
ITEMS = """{%- for line in lines %}
                  {%- assign left = line.quantity | minus: line.canceled | minus: line.shipped %}
                  {%- if line.ships and left > 0 %}
                  <tr>
                    <td width="56" valign="top" style="padding:10px 12px 10px 0;border-top:1px solid #e4e6eb;">{% if line.image %}<img src="{{ line.image }}" width="44" height="44" alt="" style="display:block;border-radius:4px;object-fit:cover;">{% endif %}</td>
                    <td style="padding:10px 0;border-top:1px solid #e4e6eb;font-size:14px;line-height:20px;">{{ line.name | escape }}{% if line.variant %}<br><span style="color:#667085;">{{ line.variant | escape }}</span>{% endif %}{% if line.sku %}<br><span style="color:#667085;">{{ line.sku | escape }}</span>{% endif %}</td>
                    <td align="right" valign="top" style="padding:10px 0;border-top:1px solid #e4e6eb;font-size:14px;line-height:20px;white-space:nowrap;">&times; {{ left }}</td>
                  </tr>
                  {%- endif %}
                  {%- endfor %}"""
P = '<p style="margin:0 0 16px;font-size:15px;line-height:24px;">%s</p>'
QUOTE = '<p style="margin:0 0 20px;padding:14px 16px;background-color:#f5f6f8;border-radius:6px;font-size:15px;line-height:24px;">%s</p>'
TABLE = '<table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="margin:0 0 20px;">%s</table>'
ADDRESS = '<p style="margin:0 0 20px;font-size:15px;line-height:22px;"><strong>Ship to</strong><br>{{ buyer.name | escape }}<br>{{ buyer.address1 | escape }}{% if buyer.address2 %}<br>{{ buyer.address2 | escape }}{% endif %}<br>{{ buyer.city | escape }}{% if buyer.state %}, {{ buyer.state | escape }}{% endif %} {{ buyer.zip | escape }}<br>{{ buyer.country | escape }}{% if buyer.phone %}<br>{{ buyer.phone | escape }}{% endif %}</p>'

LINES = [{"name": "Brass anchor lamp", "variant": "Small", "sku": "LAMP-S", "quantity": 1, "canceled": 0, "shipped": 0, "ships": True}, {"name": "Cotton rope, 10 m", "sku": "ROPE-10", "quantity": 2, "canceled": 0, "shipped": 0, "ships": True}]
ORDER = {"id": "6735c0a1e1b2c3d4e5f60711", "number": "1042-1", "order_number": "1042", "seller_name": "North Pier", "seller_email": "hello@northpier.example", "currency": "USD", "status": "to_ship", "ship_by": "2027-01-08T23:59:59.000Z",
         "buyer": {"name": "Ana Ruiz", "address1": "214 Hollis Street", "city": "Portland", "state": "ME", "zip": "04101", "country": "US"}, "lines": LINES, "amounts": {"net": 118.8}}
APPLICATION = {"id": "6735c0a1e1b2c3d4e5f60712", "shop_name": "North Pier", "contact_name": "Ellen Marsh", "email": "hello@northpier.example", "country": "US", "website": "https://northpier.example", "ships_from": "Rockland, Maine", "sells": "Brass lamps and rope goods we make in our workshop."}
SHOP = {"id": "6735c0a1e1b2c3d4e5f60713", "name": "North Pier", "email": "hello@northpier.example", "contact_name": "Ellen Marsh"}

EMAILS = {
 "application-received": dict(collection="applications", event="created", admin=True, label="Seller application received", description="Tells the store’s administrators that someone asked to sell.",
   subject="New seller application: {{ shop_name }}", heading="{{ shop_name | escape }} wants to sell with you",
   body=[P % "{{ contact_name | escape }} ({{ email | escape }}) sent an application.", QUOTE % "{{ sells | escape | newline_to_br }}",
         P % "{% if website %}Website: <a href=\"{{ website | escape }}\" style=\"color:#14161f;\">{{ website | escape }}</a><br>{% endif %}{% if ships_from %}Ships from: {{ ships_from | escape }}<br>{% endif %}Country: {{ country | escape }}",
         "{% if settings.sellers.auto_approve %}" + P % "Automatic approval is on, so their shop is already being set up." + "{% endif %}"],
   button=("Review applications", "{{ app.admin_url }}"), sample=APPLICATION),
 "application-received-applicant": dict(collection="applications", event="created", contact="email", conditions={"$settings.sellers.auto_approve": {"$ne": True}}, label="Seller application received (to the applicant)", description="Tells an applicant their application arrived.",
   subject="We got your application to sell at {{ store.name }}", heading="We got your application",
   body=[P % "Hi {{ contact_name | escape }}, thank you for applying to sell at {{ store.name | escape }} as {{ shop_name | escape }}. We’ll read it and answer by email."], sample=APPLICATION),
 "application-approved": dict(collection="applications", event="approved", contact="email", label="Seller application approved", description="Tells an applicant they can set up their shop.",
   subject="You can sell at {{ store.name }}", heading="Welcome aboard, {{ shop_name | escape }}",
   body=[P % "Your application is approved. Sign in with your {{ store.name | escape }} account to set up your shop: tell shoppers who you are, set up payments with Stripe, and add your first listing."],
   button=("Set up your shop", SHOP_AREA), sample=APPLICATION),
 "application-declined": dict(collection="applications", event="declined", contact="email", label="Seller application declined", description="Tells an applicant they weren’t approved, with the reason when there is one.",
   subject="Your application to sell at {{ store.name }}", heading="About your application",
   body=[P % "Hi {{ contact_name | escape }}, thank you for applying to sell at {{ store.name | escape }}. We can’t offer {{ shop_name | escape }} a shop right now.", "{% if decline_reason %}" + QUOTE % "{{ decline_reason | escape | newline_to_br }}" + "{% endif %}"], sample={**APPLICATION, "decline_reason": "We already have several shops with brass lighting. You’re welcome to apply again next year."}),
 "order-to-ship": dict(collection="seller-orders", event="created", conditions={"status": "to_ship"}, contact="seller_email", label="New order to ship", description="Tells a seller about a new order, with what to send and where.",
   subject="New order {{ number }}: ship by {{ ship_by | date: '%b %-d' }}", heading="You have a new order",
   body=[P % "Order {{ number }} is ready to ship. Please send it by <strong>{{ ship_by | date: '%A, %B %-d' }}</strong>.", TABLE % ITEMS, ADDRESS, "{% if buyer.note %}" + QUOTE % "{{ buyer.note | escape | newline_to_br }}" + "{% endif %}"],
   button=("Open the order", SELLER + "#/orders/{{ id }}"), sample=ORDER),
 "order-late": dict(collection="seller-orders", event="late", contact="seller.email", label="Order is late", description="Reminds a seller, once, of an order past its ship-by day.",
   subject="Order {{ number }} is late", heading="Order {{ number }} should have shipped",
   body=[P % "This order was due out by {{ ship_by | date: '%A, %B %-d' }}. If you’ve sent it already, add the shipment so the shopper can follow it. If you can’t send it, cancel the items so they can be refunded.", TABLE % ITEMS],
   button=("Open the order", SELLER + "#/orders/{{ id }}"), sample=ORDER),
 "order-canceled": dict(collection="seller-orders", event="canceled", contact="seller.email", conditions={"canceled_by": {"$ne": "seller"}}, label="Order canceled (to the seller)", description="Tells a seller not to ship an order that was canceled.",
   subject="Don’t ship order {{ number }}", heading="Order {{ number }} was canceled",
   body=[P % "Please don’t send anything for this order. If it’s already on its way, reply to this email so we can sort it out."], sample={**ORDER, "status": "canceled"}),
 "listing-sent-back": dict(collection="listing-reviews", event="created", conditions={"decision": {"$in": ["changes", "hide"]}}, contact="seller_email", label="Listing needs changes", description="Tells a seller what the store asked them to change, or that a listing was taken down.",
   subject="{% if decision == 'hide' %}{{ product_name }} was taken down{% else %}{{ product_name }} needs changes{% endif %}",
   heading="{% if decision == 'hide' %}{{ product_name | escape }} was taken down{% else %}{{ product_name | escape }} needs changes{% endif %}",
   body=["{% if decision == 'hide' %}" + P % "{{ store.name | escape }} took this listing off sale." + "{% elsif on_sale %}" + P % "Your changes weren’t approved yet. The listing stays on sale as it was." + "{% else %}" + P % "Please change this before the listing can go on sale." + "{% endif %}",
         "{% if note %}" + QUOTE % "{{ note | escape | newline_to_br }}" + "{% endif %}"],
   button=("Open the listing", SELLER + "#/listings/{{ product_id }}"), sample={"id": "6735c0a1e1b2c3d4e5f60714", "product_id": "6735c0a1e1b2c3d4e5f60716", "product_name": "Brass anchor lamp", "seller_email": "hello@northpier.example", "decision": "changes", "on_sale": False, "note": "Please add a photo of the lamp switched on, and its height."}),
 "first-listing": dict(collection="sellers", event="first_live", contact="email", label="First listing on sale", description="Tells a seller their first listing was approved.",
   subject="Your first listing is on sale", heading="{{ name | escape }} is open for business",
   body=[P % "Your first listing is approved. {% if status == 'active' %}Shoppers can buy it now.{% else %}It goes on sale as soon as your payments are set up.{% endif %}"],
   button=("Open your shop", SHOP_AREA), sample={**SHOP, "status": "active"}),
 "payments-blocked": dict(collection="sellers", event="payments_blocked", contact="email", repeat=True, label="Seller’s payments stopped", description="Tells a seller that Stripe needs something before they can be paid.",
   subject="Stripe needs something before you can be paid", heading="Your payments are on hold",
   body=[P % "Stripe can’t send money to {{ name | escape }} right now. This usually means it needs a document or a detail confirmed. Your orders are safe: we’ll send what’s waiting as soon as it’s sorted."],
   button=("See what’s needed", SHOP_AREA + "#/payments"), sample=SHOP),
 "seller-suspended": dict(collection="sellers", event="suspended", contact="email", repeat=True, label="Shop suspended", description="Tells a seller their shop was closed by the store, with the reason when there is one.",
   subject="Your shop at {{ store.name }} is closed", heading="{{ name | escape }} is closed for now",
   body=[P % "Your listings are off sale. Please still send the orders you already have.", "{% if suspend_reason %}" + QUOTE % "{{ suspend_reason | escape | newline_to_br }}" + "{% endif %}", P % "Reply to this email if you have questions."], sample={**SHOP, "suspend_reason": "Several orders from last month never shipped."}),
 "seller-email-changed": dict(collection="sellers", event="email_changed", contact="previous_email", repeat=True, label="Shop’s email address changed", description="Tells the address a seller’s emails went to before that it was changed.",
   subject="The email address of {{ name }} was changed", heading="Your shop’s email address was changed",
   body=[P % "Emails about {{ name | escape }} at {{ store.name | escape }} now go to {{ email | escape }}.", P % "If you didn’t change this, tell the store right away: someone else may be using your account."], sample={**SHOP, "email": "orders@northpier.example", "previous_email": "hello@northpier.example"}),
 "message-to-seller": dict(collection="messages", event="created", contact="seller_email", label="Shopper’s message (to the seller)", description="Sends a seller a shopper’s question. The button starts their answer.",
   subject="Question about {{ subject }}", heading="{{ from_name | default: 'A shopper' | escape }} asks about {{ subject | escape }}",
   body=[QUOTE % "{{ body | escape | newline_to_br }}", P % "Answer {{ from_name | default: 'them' | escape }} at {{ from_email | escape }}. Replies to this email go to {{ store.name | escape }}."],
   button=("Answer by email", "mailto:{{ from_email | escape }}?subject={{ subject | url_encode | replace: '+', '%20' }}"), sample={"id": "6735c0a1e1b2c3d4e5f60715", "seller_name": "North Pier", "seller_email": "hello@northpier.example", "from_name": "Ana", "from_email": "ana@example.com", "subject": "Brass anchor lamp", "body": "Does the lamp come with a bulb, and how long is the cord?"}),
 "refund-to-divide": dict(collection="refund-decisions", event="created", conditions={"status": "open"}, admin=True, label="Refund to divide", description="Asks the store which seller a refund is for, when an order has several.",
   subject="Which seller is the refund on order {{ order_number }} for?", heading="Choose who the refund is for",
   body=[P % "You refunded {{ amount | currency: currency }} on order {{ order_number }}, which has items from several sellers. Their payments for this order wait until you say whose share it comes out of."],
   button=("Divide the refund", "{{ app.admin_url }}"), sample={"id": "6735c0a1e1b2c3d4e5f60716", "order_number": "1042", "amount": 25, "currency": "USD"}),
 "order-attention": dict(collection="seller-orders", event="attention", admin=True, label="A seller’s payment needs attention", description="Tells the store when a payment to a seller failed several times.",
   subject="{{ seller_name }}’s payment for order {{ order_number }} needs you", heading="A payment to {{ seller_name | escape }} didn’t go through",
   body=[P % "We tried several times to settle order {{ number }} with {{ seller_name | escape }}.", "{% if settle_error %}" + QUOTE % "{{ settle_error | escape }}" + "{% endif %}"],
   button=("Open Marketplace", "{{ app.admin_url }}"), sample={**ORDER, "settle_error": "You have insufficient available funds in your Stripe account."}),
 "dispute-opened": dict(collection="disputes", event="created", conditions={"status": "open"}, admin=True, label="Card dispute opened", description="Tells the store that a shopper disputed a payment for sellers’ items.",
   subject="Dispute on order {{ order_number }}", heading="A payment on order {{ order_number }} is disputed",
   body=[P % "The shopper’s bank disputes {{ amount | currency: currency }}. Payments to this order’s sellers wait until it’s decided.{% if date_evidence_due %} Answer in Stripe by {{ date_evidence_due | date: '%B %-d' }}.{% endif %}"],
   button=("Open Stripe", "https://dashboard.stripe.com/disputes"), sample={"id": "6735c0a1e1b2c3d4e5f60717", "order_number": "1042", "amount": 130, "currency": "USD", "date_evidence_due": "2027-01-20T23:59:59.000Z"}),
}

LAYOUT = """<!doctype html>
<html>
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>%(heading)s</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f4f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#14161f;">
    <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="background-color:#f4f5f7;">
      <tr>
        <td align="center" style="padding:32px 16px;">
          <table role="presentation" width="100%%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:8px;">
            <tr>
              <td style="padding:32px;">
                <p style="margin:0 0 24px;font-size:15px;font-weight:600;">{{ store.name | escape }}</p>
                <h1 style="margin:0 0 16px;font-size:22px;line-height:28px;font-weight:600;">%(heading)s</h1>
                %(body)s%(button)s%(foot)s
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>
"""
BUTTON = """
                <p style="margin:8px 0 0;"><a href="%s" style="display:inline-block;padding:11px 20px;background-color:#14161f;color:#ffffff;font-size:15px;line-height:20px;font-weight:600;text-decoration:none;border-radius:6px;">%s</a></p>"""
FOOT = """
                {%- if store.support_email %}
                <p style="margin:24px 0 0;font-size:13px;line-height:20px;color:#667085;">Questions? Email <a href="mailto:{{ store.support_email }}" style="color:#667085;">{{ store.support_email }}</a>.</p>
                {%- endif %}"""

os.makedirs("notifications", exist_ok=True)
for name, e in EMAILS.items():
    manifest = {k: e[k] for k in ("collection", "label", "description") if k in e}
    manifest["method"] = "email"
    if "{{ seller." in e.get("button", ("", ""))[1]: manifest["query"] = {"expand": ["seller"]}
    for k in ("contact", "admin", "event", "repeat", "conditions", "subject", "sample"):
        if k in e: manifest[k] = e[k]
    with open(f"notifications/{name}.json", "w") as f: f.write(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    html = LAYOUT % dict(heading=e["heading"], body="\n                ".join(e["body"]), button=BUTTON % (e["button"][1], e["button"][0]) if "button" in e else "", foot="" if e.get("admin") else FOOT)
    with open(f"notifications/{name}.tpl", "w") as f: f.write(html)
print(len(EMAILS), "emails")
