-- A Google Play account can hold several live subscriptions at once (a plan
-- switch that didn't replace the old one, a second device, a retried
-- purchase), each under its own purchase token. syncPlaySubscription now
-- keeps one row per token (keyed by externalId) so each keeps its own plan
-- and lifecycle, and plan resolution takes the highest across a did's active
-- rows. The one-row-per-did cap that index enforced (added for issue #484's
-- concurrent-first-purchase race, which the (provider, externalId) unique
-- index still closes at the token level) now forbids the very second row a
-- second live token needs, so it goes.
DROP INDEX "Subscription_did_play_key";
