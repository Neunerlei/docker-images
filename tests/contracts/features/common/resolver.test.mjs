// Builds: nginx
// Spec: docs/common.md › "NGINX DNS Resolution"
// Tests: the resolver directive is filled from the container nameservers with the documented defaults
// Tests: NGINX_RESOLVER overrides the detected servers and the timeout knobs tune the directive
// Tests: the resolver detection collects several nameservers in order

// Feature contract for the NGINX resolver configuration.
//
// Documentation promises (docs/common.md › "NGINX DNS Resolution"):
// - "the entrypoint fills the resolver snippet from the container's actual
//   nameservers on every boot: Docker (user-defined networks) → the embedded
//   Docker DNS at 127.0.0.11"
// - "Override the detected servers with NGINX_RESOLVER (space-separated list
//   for multiple servers)"
// - "NGINX_RESOLVER_VALID_TIMEOUT (default 30s, the valid= cache TTL for
//   resolved addresses) and NGINX_RESOLVER_TIMEOUT (default 5s, the query
//   timeout) tune the corresponding resolver directives."
//
// The directive is read with `nginx -T` inside the container: the rendered
// resolver snippet appears with its directive lines
// (`resolver <servers> valid=<ttl>;`, `resolver_timeout <timeout>;`).
//
// The automatic case needs a user-defined network: on the default --network
// none the container has no nameservers, so the detected value would be the
// 127.0.0.11 fallback. On the dedicated network created with createNetwork()
// the /etc/resolv.conf names the embedded Docker DNS 127.0.0.11 (the value
// the documentation describes as "the container's actual nameservers" for
// user-defined networks) — asserted as the input of the fill, alongside the
// directive. The override case runs without a network: NGINX_RESOLVER is set
// explicitly, so the detection is irrelevant.
//
// The boot log prints the detected resolver list in an NGINX_RESOLVER=… line
// whose value depends on the machine (07-open-questions.md, observation 4) —
// this contract asserts the rendered directive instead and never that log
// line. The override values 192.0.2.10/192.0.2.11 are TEST-NET-1 addresses
// (RFC 5737): fixed documentation-only addresses, deterministic inputs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { targetOrSkip } from '../../../lib/builds.mjs';
import { createNetwork, startDetached, exec, remove } from '../../../lib/containers.mjs';
import { renderedNginxConfig, waitUntilReady } from '../../../lib/boot.mjs';
import { bootLog, assertWarningSet } from '../../../lib/boot-log.mjs';

test('the resolver directive is filled from the container nameservers with the documented defaults', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // A user-defined network: its /etc/resolv.conf names the embedded Docker
  // DNS 127.0.0.11 (docs/common.md › "NGINX DNS Resolution").
  const network = await createNetwork('resolver');
  const c = await startDetached({ image, name: 'resolver-auto', network });
  try {
    await waitUntilReady(c);

    // The input of the fill: the container's actual nameservers.
    const resolvConf = await exec(c, ['cat', '/etc/resolv.conf']);
    assert.match(
      resolvConf.stdout,
      /^nameserver 127\.0\.0\.11$/m,
      'docs/common.md › "NGINX DNS Resolution": on a user-defined network the container nameservers are the embedded '
        + `Docker DNS 127.0.0.11; expected a "nameserver 127.0.0.11" line in /etc/resolv.conf, got:\n${resolvConf.stdout.slice(0, 1000)}`,
    );

    // The resolver snippet is filled from them, with the documented defaults
    // of the two knobs (valid=30s, query timeout 5s).
    const config = await renderedNginxConfig(c);
    assert.match(
      config,
      /^resolver 127\.0\.0\.11 valid=30s;$/m,
      'docs/common.md › "NGINX DNS Resolution": the resolver directive is filled from the container nameservers, the '
        + `valid= TTL defaults to 30s; expected the line "resolver 127.0.0.11 valid=30s;" in the nginx -T dump, got:\n${config.slice(0, 2000)}`,
    );
    assert.match(
      config,
      /^resolver_timeout 5s;$/m,
      'docs/common.md › "NGINX DNS Resolution": the query timeout defaults to 5s; '
        + `expected the line "resolver_timeout 5s;" in the nginx -T dump, got:\n${config.slice(0, 2000)}`,
    );

    // No documentation promise announces a warning for this boot: [].
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('NGINX_RESOLVER overrides the detected servers and the timeout knobs tune the directive', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // The override runs without a network: NGINX_RESOLVER is set explicitly, so
  // the detection cannot interfere with the assertion (07-open-questions.md,
  // observation 4). The addresses are TEST-NET-1 documentation addresses.
  const c = await startDetached({
    image,
    name: 'resolver-override',
    env: {
      NGINX_RESOLVER: '192.0.2.10 192.0.2.11',
      NGINX_RESOLVER_VALID_TIMEOUT: '60s',
      NGINX_RESOLVER_TIMEOUT: '2s',
    },
  });
  try {
    await waitUntilReady(c);

    const config = await renderedNginxConfig(c);
    // The override accepts a space-separated list for multiple servers.
    assert.match(
      config,
      /^resolver 192\.0\.2\.10 192\.0\.2\.11 valid=60s;$/m,
      'docs/common.md › "NGINX DNS Resolution": NGINX_RESOLVER overrides the detected servers (space-separated list '
        + `for multiple servers) and NGINX_RESOLVER_VALID_TIMEOUT sets the valid= TTL; expected the line "resolver 192.0.2.10 192.0.2.11 valid=60s;" in the nginx -T dump, got:\n${config.slice(0, 2000)}`,
    );
    assert.match(
      config,
      /^resolver_timeout 2s;$/m,
      'docs/common.md › "NGINX DNS Resolution": NGINX_RESOLVER_TIMEOUT sets the query timeout of the resolver '
        + `directive; expected the line "resolver_timeout 2s;" in the nginx -T dump, got:\n${config.slice(0, 2000)}`,
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});

test('the resolver detection collects several nameservers in order', async (t) => {
  const image = targetOrSkip(t, 'nginx');
  if (image === null) return;
  // Two --dns servers without a network (the helpers' default): Docker writes
  // the --dns servers into /etc/resolv.conf exactly, in the given order — on
  // a user-defined network /etc/resolv.conf would always name only the
  // embedded DNS 127.0.0.11. The detection reads the nameserver lines in
  // order (docs/common.md › "NGINX DNS Resolution": the snippet is filled
  // from the container's actual nameservers). The addresses are TEST-NET-1
  // documentation addresses (RFC 5737), deterministic inputs.
  const c = await startDetached({ image, name: 'resolver-multi-dns', dns: ['192.0.2.10', '192.0.2.11'] });
  try {
    await waitUntilReady(c);

    // The input of the fill: both --dns servers, in this order.
    const resolvConf = await exec(c, ['cat', '/etc/resolv.conf']);
    const nameservers = resolvConf.stdout.split('\n')
      .filter((line) => line.startsWith('nameserver '))
      .map((line) => line.slice('nameserver '.length).trim());
    assert.deepEqual(
      nameservers,
      ['192.0.2.10', '192.0.2.11'],
      'docs/common.md › "NGINX DNS Resolution": without a network the container nameservers are the --dns servers, in the given order; expected ["192.0.2.10", "192.0.2.11"], got:\n'
        + JSON.stringify(nameservers) + '\nin:\n' + resolvConf.stdout.slice(0, 1000),
    );

    // The resolver directive lists both addresses in this order, with the
    // documented default valid= TTL (30s).
    const config = await renderedNginxConfig(c);
    assert.match(
      config,
      /^resolver 192\.0\.2\.10 192\.0\.2\.11 valid=30s;$/m,
      'docs/common.md › "NGINX DNS Resolution": the resolver detection collects several nameservers in order — the resolver directive lists both --dns servers in resolv.conf order; expected the line "resolver 192.0.2.10 192.0.2.11 valid=30s;" in the nginx -T dump, got:\n'
        + config.slice(0, 2000),
    );
    assertWarningSet(await bootLog(c), []);
  } finally {
    await remove(c);
  }
});
