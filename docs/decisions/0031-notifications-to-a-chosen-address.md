# ADR-0031: Notifications go to an address the user chooses

## Status

Accepted for issue #167.

## Context

A rule can fail or wait for an approval for days before anyone opens PaperWrench.
Home Assistant, n8n and ntfy all accept a request at an address that is itself the
secret, usually on the local network.

## Decision

One address per user, encrypted with the credential key and only shown by its host.
Two formats: a generic JSON message, and the one of ntfy.

A notification is written in the transaction of the change it announces, then sent
by a separate loop. A slow or absent service never delays a job, and nothing is lost
when PaperWrench stops in between. Three attempts, then it is dropped.

Messages hold counts, states and the name of the rule. Titles and values never leave.

Private addresses are allowed, since that is where these services are. This lets a
signed-in user make the server send a request inside the network. It is limited to
this one message, without redirects, with an answer reduced to accepted or not, and
ten tests per minute. Link-local addresses, which serve cloud credentials, are
refused. An operator can turn everything off with `PAPERWRENCH_WEBHOOKS`.

## Consequences

Without a credential key there are no notifications. A message can arrive twice. A
name that changes address between the check and the request is not caught.
