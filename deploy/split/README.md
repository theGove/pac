# Split test deployment

The single-host test deployment in `deploy/container` runs every party on one machine. This one puts
the parties on separate machines, so the separation the protocol relies on can be seen and tested:

| Host | Party | Runs |
| --- | --- | --- |
| Steward host | The test steward | The steward's job: countersigns the parties' entries, publishes the registry and its log, test witness (`steward.compose.yaml`) |
| University host | The university | Connector and LMS (`deploy/container`, connector only) |
| Operator host | The operator | Dev operator, registry log mirror, course-mode client (`operator.compose.yaml`) |
| Scorer host | The scorer, an outside vendor and a publisher | Scorer and sample vendor (`scorer.compose.yaml`); the sample publisher's bundle |

Each Oracle Cloud free-tier server (1 GB of memory) is enough for one of the two outside hosts: the
services use about 25–60 MiB each. Don't build the image there; `steward.sh` copies it from the steward
host. The steward host needs no inbound connections: the registry reaches everyone through the
operator's mirror.

## Keys

Each party makes and keeps its own key on its own host (`/opt/pac/keys`): the operator's key and its
checks key on the operator host; the scorer's, the sample vendor's and the sample publisher's on the
scorer host. They never leave it. `party.sh` makes them, and each party signs its own registry entry;
the steward only countersigns. The operator signs its scoring packages and its client release, and the
publisher its bundle, on their own hosts.

A registered entry can't be changed. When a party moves to a new address, `party.sh` makes it a new key,
and the steward revokes the old one from the day the new one starts: this test steward treats a party's
new key as replacing its old one. A scoring package's entry ID has no key in it, so after the checks key
changes, the packages in `examples/scoring` need new versions.

The steward host keeps only the steward's key and the test witness's (`out/keys`). A real witness is
run by someone else.

## Setting up

On each outside host: install Docker and the compose plugin, open ports 80 and 443 (in the cloud's
network rules and the host firewall, saved so they survive a reboot), add swap if it has 1 GB of
memory, and write `/opt/pac/.env` from `split.env.example`. The steward host needs SSH access to both
with passwordless sudo.

On the steward host: install Docker, clone the repository, and write `deploy/split/.env` from
`split.env.example` (the four host names). Then:

```sh
OPERATOR_SSH=user@operator-host SCORER_SSH=user@scorer-host sh deploy/split/steward.sh
```

It builds the image and sends it to both hosts, has the parties there make or keep their keys and sign
their entries, collects the entries, the scoring packages and the bundle, countersigns and publishes the
registry, sends everything where it is used, and restarts the services. It ends by printing the client
release hash. On the university host, pin that hash and restart the connector:

```sh
sh deploy/split/university.sh <hash>
```

The university host builds its own connector image from the repository. The operator's own data
(`/opt/pac/data`) stays on the operator host.

## Moving names to the new hosts

Each host's Caddy gets its own certificates once the names point at it. To move a running
deployment without a gap, copy the old host's existing certificates for the moved names into
`/opt/pac/caddy-data/caddy/certificates/<acme directory>/`, then change the old host's Caddy
sites for those names to forward to the new host until DNS moves:

```
pac-operator.example.org {
	reverse_proxy https://<operator host address> {
		transport http {
			tls_server_name pac-operator.example.org
		}
	}
}
```

After DNS points at the new hosts, remove those sites from the old host.
