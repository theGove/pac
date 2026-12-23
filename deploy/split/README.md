# Split test deployment

The single-host test deployment in `deploy/container` runs every party on one machine. This one puts
the parties on separate machines, so the separation the protocol relies on can be seen and tested:

| Host | Party | Runs |
| --- | --- | --- |
| Steward host | The test steward | The build job (client, bundle, scoring packages, signed registry and log, test witness): `steward.compose.yaml` |
| University host | The university | Connector and LMS (`deploy/container`, connector only) |
| Operator host | The operator | Dev operator, registry log mirror, course-mode client (`operator.compose.yaml`) |
| Scorer host | The scorer, and an outside vendor | Scorer and sample vendor (`scorer.compose.yaml`) |

Each Oracle Cloud free-tier server (1 GB of memory) is enough for one of the two outside hosts: the
services use about 25–60 MiB each. Don't build the image there; `push.sh` copies it from the steward
host. The steward host needs no inbound connections: the registry reaches everyone through the
operator's mirror.

The build job still makes the test keys of every party, so they all sit on the steward host
(`out/keys`, `operator-data`). In a real deployment each party makes and keeps its own key and sends
the steward only its public key.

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

It builds the image and runs the build job, then runs `push.sh`, which copies the image, the built
files and the two compose files to the outside hosts and restarts their services. It ends by printing
the client release hash. On the university host, pin that hash and restart the connector:

```sh
sh deploy/split/university.sh <hash>
```

The university host builds its own connector image from the repository. The operator's own data
(`/opt/pac/data`) stays on the operator host. To move an existing steward, copy its `out` folder and
the build's operator key (`operator-data`) to `deploy/split` on the new host; the keys move with them,
so the registry doesn't change.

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
