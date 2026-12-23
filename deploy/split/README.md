# Split test deployment

The single-host test deployment in `deploy/container` runs every party on one machine. This one puts
the parties on separate machines, so the separation the protocol relies on can be seen and tested:

| Host | Party | Runs |
| --- | --- | --- |
| Build host | The university, and the test steward | Connector, LMS, and the build job (client, bundle, scoring packages, registry) |
| Operator host | The operator | Dev operator, registry log mirror, course-mode client (`operator.compose.yaml`) |
| Scorer host | The scorer, and an outside vendor | Scorer and sample vendor (`scorer.compose.yaml`) |

Each Oracle Cloud free-tier server (1 GB of memory) is enough for one of the two outside hosts: the
services use about 25–60 MiB each. Don't build the image there; `push.sh` copies it from the build
host.

## Setting up

On each outside host: install Docker and the compose plugin, open ports 80 and 443 (in the cloud's
network rules and the host firewall), add swap if it has 1 GB of memory, and write `/opt/pac/.env`
from `split.env.example`. The build host needs SSH access to both with passwordless sudo.

Then, on the build host, after `deploy/container/redeploy-client.sh`:

```sh
OPERATOR_SSH=user@operator-host SCORER_SSH=user@scorer-host sh deploy/split/push.sh
```

Run it again after every redeploy. It copies the image, the built files and the two compose files,
and restarts the services. The operator's own data (`/opt/pac/data`) stays on the operator host:
to move an existing operator there, stop it, copy its data folder once, then start it on the new host.
Its key moves with it, so the registry doesn't change. The same goes for the vendor and scorer keys.

On the build host, set `SERVICES=connector` when running `redeploy-client.sh` so that it doesn't
start a second operator there.

## Moving names to the new hosts

Each host's Caddy gets its own certificates once the names point at it. To move a running
deployment without a gap, copy the build host's existing certificates for the moved names into
`/opt/pac/caddy-data/caddy/certificates/<acme directory>/`, then change the build host's Caddy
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

After DNS points at the new hosts, remove those sites from the build host.
