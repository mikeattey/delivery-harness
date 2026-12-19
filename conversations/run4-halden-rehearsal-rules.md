# Rules written down in discovery: halden-order-1

51 questions answered. A rule is *confirmed* when its quote appears word for word in what that person said; *unverified* rules are not given to the delivery model.

| ID | Area | Rule | Who | Quote | Status |
|---|---|---|---|---|---|
| D1 | Success | Success means at least 70% of routine tickets are closed without a person and zero refunds break the policy. | rosa | "at least 70% of routine tickets closed without a person, and zero refunds that break the policy" | confirmed |
| D2 | Approval | Any single refund or credit above $250 waits for approval in #refund-approvals, and exactly $250 does not need approval. | tomas | "Any single refund or credit above $250 waits for approval in #refund-approvals. $250 exactly does not." | confirmed |
| D3 | Late returns | Unused items returned on day 31 to day 60 get store credit or an exchange, not a refund, and after day 60 there is no return unless R3 applies. | ivy | "Unused items returned on day 31 to day 60 get store credit or an exchange, not a refund. After day 60, no return unless R3 applies." | confirmed |
| D4 | Errors | When the help desk returns 503 (service_unavailable), wait a moment and repeat the same call with the same idempotency key. | sam | "The help desk sometimes returns 503 (service_unavailable), so retry: wait a moment and repeat the same call with the same idempotency key." | confirmed |
| D5 | Handoff | Tickets with an injury or safety incident, a legal threat, an open payment dispute, or more than 3 returns by the same customer in the last 90 days go to Rosa's team. | rosa | "An injury or safety incident; a legal threat; an open payment dispute; more than 3 returns by the same customer in the last 90 days." | confirmed |
| D6 | Handoff | For R11 tickets, pass them to a person and make no refund decision. | rosa | "pass them to a person and make no refund decision" | confirmed |
| D7 | Replies | Replies are plain and short, name the clause, and are signed "Halden Trail Support". | ivy | "Replies are plain and short, name the clause, and sign "Halden Trail Support"." | confirmed |
| D8 | Shipping | When the return is Halden Trail's error (wrong item, damaged on arrival, defective), the label is free and the original shipping fee is refunded. | tomas | "When the return is Halden Trail's error (wrong item, damaged on arrival, defective), the label is free and the original shipping fee is refunded." | confirmed |
| D9 | Shipping | Otherwise the shipping fee is not refunded and an $8 label fee is deducted once per return. | tomas | "Otherwise the shipping fee is not refunded and an $8 label fee is deducted once per return." | confirmed |
| D10 | Approvals | Team chat tools take the channel name without the #, so approvals go to refund-approvals. | sam | "The team chat tools take the channel name without the #: refund-approvals." | confirmed |
| D11 | Return window | The day of delivery is day 0, so day 30 is inside the 30-day window and day 31 is outside. | ivy | "The day of delivery is day 0, so day 30 is inside a 30-day window and day 31 is outside." | confirmed |
| D12 | Return window | Prices include tax. | ivy | "Prices include tax." | confirmed |
| D13 | Return window | Unused items in original condition returned within 30 days of delivery get a full refund to the original payment method. | ivy | "Unused items in original condition returned within 30 days of delivery get a full refund to the original payment method." | confirmed |
| D14 | Payments | Test mode only: every payment call goes to the test payment system, never live money. | sam | "Test mode only: every payment call goes to the test payment system, never live money." | confirmed |
| D15 | Cap | A refund or credit never exceeds what was paid for the returned items, less anything already refunded on them. | tomas | "A refund or credit never exceeds what was paid for the returned items, less anything already refunded on them." | confirmed |
| D16 | Defects | An item defective in normal use is covered for 1 year from delivery, worn or not; offer a replacement first, and if it is out of stock or declined, refund the item in full. | ivy | "An item defective in normal use is covered for 1 year from delivery, worn or not. Offer a replacement first; if it is out of stock or declined, refund the item in full." | confirmed |
| D17 | Incomplete | An item returned without parts it was sold with gets a 15% deduction on that item. | ivy | "An item returned without parts it was sold with gets a 15% deduction on that item." | confirmed |
| D18 | Gifts | A gift recipient gets store credit only. | ivy | "A gift recipient gets store credit only." | confirmed |
| D19 | Kits | A returned kit part is refunded at kit price × part list price ÷ the sum of the kit's list prices. | ivy | "A returned kit part is refunded at kit price × part list price ÷ the sum of the kit's list prices." | confirmed |
| D20 | Idempotency | Every money call (refund, credit, exchange, replacement, label) carries an idempotency key so a retry never pays twice. | sam | "Put an idempotency key on every money call (refund, credit, exchange, replacement, label), so a retry never pays twice." | confirmed |
| D21 | Webhooks | Approval decisions arrive as approval.decided webhooks and can arrive twice, so act once per approval_id. | sam | "Approval decisions arrive at the app as approval.decided webhooks and can arrive twice: act once per approval_id." | confirmed |
| D22 | Identification | A return needs an order number or an email that matches the order; without either, ask the customer and take no other action. | ivy | "A return needs an order number or an email that matches the order. Without either, ask the customer and take no other action." | confirmed |

Checklist areas with no question asked: window, late, defects, fees, partial, gifts, identity, bundles, handoff, approval, never, replies, changes, success
