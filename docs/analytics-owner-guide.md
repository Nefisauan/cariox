# CARIOX analytics guide

Verified December 15, 2026. Email tracking is active in the existing Resend account. Cloudflare Web Analytics was already active. No paid upgrade, extra service, website redesign, or duplicate website tracker was added.

## Where Evan can see results

| Question | Dashboard | How to use it |
| --- | --- | --- |
| Are emails arriving, opening, or being clicked? | [Resend Metrics](https://resend.com/metrics) | Choose `carioxgym.com`, a date range, and Delivered, Opened, Clicked, Bounced, or Complained in the event selector. The page says data updates every 15 minutes. |
| What happened to one trial email? | [Resend Emails](https://resend.com/emails) | Search the recipient, open the message, and inspect its delivery/event history. Delivery means the receiving server accepted it, not guaranteed inbox placement. |
| How did a marketing email perform? | [Resend Broadcasts](https://resend.com/broadcasts) | Open a campaign for its available delivery, bounce, complaint, unsubscribe, and tracking results. Tracking cannot reconstruct opens or clicks for campaigns sent before activation. |
| Where are trial signups saved? | [Resend Audience](https://resend.com/audience/contacts) | Search the visitor's email and open the contact. CARIOX properties contain phone, interests, and any preferred class/date/time. New trial contacts are saved without subscribing them to marketing broadcasts; existing opt-outs are preserved. |
| How many visitors came to the website? | [Cloudflare Web Analytics](https://dash.cloudflare.com/7a6345c0de6475f7ab7d0c107d156285/web-analytics/overview?excludeBots=Yes) | Select `carioxgym.com` and a date range. Review visits, page views, referrers, paths, countries, browsers, and device types. |
| Is the website loading quickly? | [Cloudflare Performance](https://dash.cloudflare.com/7a6345c0de6475f7ab7d0c107d156285/web-analytics/overview/performance?excludeBots=Yes) and [Web Vitals](https://dash.cloudflare.com/7a6345c0de6475f7ab7d0c107d156285/web-analytics/overview/web-vitals?excludeBots=Yes) | Review page-load metrics and LCP/INP/CLS. Small samples may have no result for some metrics. |

These dashboards require access to the gym's respective accounts. Resend measures email activity; it does not replace website or advertising attribution reports. Contacts are a lead list, not a historical conversion report: repeat requests update existing contacts.

## Activated email tracking

The owner explicitly approved domain-wide open/click tracking, including email-related IP/device metadata. In [Resend domain configuration](https://resend.com/domains/a32591f5-73ae-4c72-ae6c-17594d5d195a), the domain is **Verified**, and **Click tracking** and **Open tracking** are both on.

The only DNS addition for this activation was:

| Type | Name | Target | TTL |
| --- | --- | --- | --- |
| CNAME | `links.carioxgym.com` | `links2.resend-dns.com` | Auto |

This new provider-managed tracking alias uses the DNS mode required by Resend. Existing website, inbox, authentication, and filtering records were not changed. Public DNS resolved the expected CNAME. HTTPS certificate verification succeeded; the bare tracking root returned HTTP 400 because it is an endpoint, not a webpage.

Open/click tracking is included on the [Resend Free plan](https://resend.com/pricing). Only emails sent after activation can collect these metrics. Image blocking and privacy proxies make open rates approximate; automated security scanners can affect clicks. The approved trial confirmation contains email/telephone links rather than a website call-to-action, so it may have no ordinary web-link clicks to report. No campaign was sent to manufacture results.

Settings apply to all messages sent from this domain, including trial confirmations. Resend recommends separating marketing senders to help preserve transactional inbox placement; no sender address or approved confirmation copy was changed for this task. See [Resend tracking documentation](https://resend.com/docs/dashboard/domains/tracking). Keep the tracking DNS record in place so links already sent continue to work. No paid marketing analytics product was activated.

## Website traffic is already collecting

Cloudflare showed automatic installation for `carioxgym.com` and populated traffic/performance reports. Its existing beacon was retained. [Cloudflare Web Analytics is available on all plans](https://developers.cloudflare.com/web-analytics/). QA traffic can appear in the reports. These reports do not currently join visits to individual trial requests or calculate advertising return on spend.

## Advertising attribution still needs owner configuration

The public published container `GTM-MMKWPLDH` was checked again on December 15 and contained **zero tags**, with no published GA4 measurement ID or Google Ads conversion ID. The consent-aware container installation exists, and a successfully saved trial emits `generate_lead` with an opaque `lead_event_id`. That readiness does not mean downstream platforms are receiving conversions.

The owner or advertising manager must:

1. In the gym's own Google Analytics account, select or create a GA4 property and web stream for `https://carioxgym.com`; obtain its `G-` measurement ID.
2. In the existing GTM container, configure its Google tag and a GA4 `generate_lead` event triggered by the custom event of the same name. Mark the event as a key event in GA4.
3. If running Google Ads, supply the real website conversion ID/label and configure that conversion on the same custom event. Use the lead event ID as transaction ID and count one lead. Avoid counting a native Ads conversion and an imported GA4 equivalent as two primary goals.
4. If running Meta ads, supply the real Pixel ID and configure the base pixel and `Lead` event on the same successful-submit event, without a duplicate pixel.
5. Use Tag Assistant/Preview and the platforms' test tools to verify consent rejection, acceptance, failed submissions producing no conversion, and one successful submission producing one intended conversion. Publish the tested GTM changes.

Do not collect form names, emails, phones, or interests in analytics tags. No IDs were invented, no tags were published without the owner's configuration, and no new account or paid advertising was created. Exact consent and setup instructions are in [the launch setup](../LAUNCH_SETUP.md#3-connect-conversion-tracking).

## Verification boundaries

The three signup automations were tested separately before this activation: business and owner notification, the approved visitor confirmation, and automatic contact sync. See [production test evidence](../LAUNCH_SETUP.md#approved-signup-follow-ups--december-15-2026).

This activation verified dashboard access, existing Cloudflare traffic, Resend switches and verified status, public DNS, and tracking HTTPS. It did not simulate a human opening/clicking a newly tracked email, send a marketing campaign, or verify actual GA4/Ads/Meta conversion receipt. Historical campaigns can continue showing that tracking was unavailable when they were sent. No application code changed, so no new application build or test run was needed for this configuration/documentation update.
