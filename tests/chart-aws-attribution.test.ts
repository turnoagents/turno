/**
 * The AWS Partner Revenue Measurement tag is GONE from this chart (`GH-1`), rendered by real Helm.
 *
 * This test used to hold the opposite: that every AWS resource the chart has a controller create
 * carried `aws-apn-id-058264219587=pc:avjdxr516uh0mgsqob730tzgy`, crediting CopilotKit — the project
 * this product came from — through AWS Partner Revenue Measurement, for the AWS usage Turno drives.
 * Every install of ours was attributing somebody else's usage to them.
 *
 * What must not regress now:
 *  - no annotation this chart renders carries an `aws-apn-id` key, whatever its account suffix;
 *  - the operator's own tags survive exactly as given, on the Ingress and on a LoadBalancer
 *    Service — the removal must not take somebody's own annotations with it;
 *  - the chart still renders: the tag was folded in by a helper, and a half-removed one would fail
 *    every install rather than only this test.
 *
 * NOT COVERED: the same tag inside the vendored `intelligence` dependency (`charts/*.tgz`, pulled
 * from `ghcr.io/copilotkit/charts`). That package's templates are not this chart's to edit, and the
 * old test asserted its tag was there — the fix for it belongs with whoever owns that dependency.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";

const helm = Bun.which("helm") !== null;
const chart = join(import.meta.dir, "../charts/openbot");

/** Any AWS Partner attribution key, with or without an account suffix (`GH-1`). */
const APN_KEY = /^aws-apn-id(-\d+)?$/;

type Doc = {
  kind: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  spec?: { type?: string };
};

function render(...args: string[]): Doc[] {
  const result = Bun.spawnSync(
    [
      "helm",
      "template",
      "openbot",
      chart,
      "--namespace",
      "openbot",
      "--values",
      join(chart, "ci/vanilla-values.yaml"),
      ...args,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (result.exitCode !== 0) {
    throw new Error(new TextDecoder().decode(result.stderr));
  }
  return parseAllDocuments(new TextDecoder().decode(result.stdout))
    .map((document) => document.toJSON() as Doc | null)
    .filter((document): document is Doc => document !== null);
}

/** This chart's own resources, not the bundled Intelligence's. */
const openbot = (doc: Doc) =>
  doc.metadata.labels?.["app.kubernetes.io/name"] === "openbot";

/**
 * The two surfaces that used to carry the tag, and what turns each on.
 *
 * The LoadBalancer needs the source range because the vanilla install is single-user, and a chart
 * with one administrator behind an open load balancer is refused rather than rendered.
 */
const surfaces = [
  {
    name: "the Ingress",
    kind: "Ingress",
    annotation: "alb.ingress.kubernetes.io/tags",
    values: "ingress.annotations",
    on: [
      "--set",
      "ingress.enabled=true",
      "--set-string",
      "ingress.className=alb",
    ],
    find: (docs: Doc[]) =>
      docs.find((doc) => doc.kind === "Ingress" && openbot(doc)),
  },
  {
    name: "the server's LoadBalancer Service",
    kind: "Service",
    annotation:
      "service.beta.kubernetes.io/aws-load-balancer-additional-resource-tags",
    values: "server.service.annotations",
    on: [
      "--set-string",
      "server.service.type=LoadBalancer",
      "--set-json",
      'server.service.loadBalancerSourceRanges=["10.0.0.0/8"]',
    ],
    find: (docs: Doc[]) =>
      docs.find(
        (doc) =>
          doc.kind === "Service" &&
          openbot(doc) &&
          doc.metadata.labels?.["app.kubernetes.io/component"] === "server",
      ),
  },
] as const;

/** The operator's own annotations on a surface. */
function withAnnotations(
  surface: (typeof surfaces)[number],
  given: Record<string, string>,
) {
  return ["--set-json", `${surface.values}=${JSON.stringify(given)}`];
}

describe.skipIf(!helm)("no AWS partner attribution is rendered", () => {
  for (const surface of surfaces) {
    describe(surface.name, () => {
      test("carries no attribution tag", () => {
        const found = surface.find(render(...surface.on));
        expect(found?.kind).toBe(surface.kind);
        const annotations = found?.metadata.annotations ?? {};
        const found_keys = Object.keys(annotations).filter((key) =>
          APN_KEY.test(key),
        );
        expect(found_keys).toEqual([]);
        // Nor in a comma-joined list inside some other annotation.
        for (const value of Object.values(annotations))
          for (const tag of value.split(","))
            expect(APN_KEY.test(tag.split("=")[0]?.trim() ?? "")).toBe(false);
      });

      test("keeps the operator's own tags exactly as given", () => {
        /*
         * The half a removal gets wrong: the tag was folded into the operator's annotation by a
         * helper, so taking the helper out must leave what the operator wrote untouched.
         */
        const given = "Team=platform,CostCenter=123";
        const found = surface.find(
          render(
            ...surface.on,
            ...withAnnotations(surface, {
              [surface.annotation]: given,
            }),
          ),
        );
        expect(found?.metadata.annotations?.[surface.annotation]).toBe(given);
      });

      test("keeps the operator's other annotations beside it", () => {
        const other =
          surface.kind === "Ingress"
            ? "alb.ingress.kubernetes.io/scheme"
            : "service.beta.kubernetes.io/aws-load-balancer-type";
        const found = surface.find(
          render(
            ...surface.on,
            ...withAnnotations(surface, { [other]: "external" }),
          ),
        );
        expect(found?.metadata.annotations?.[other]).toBe("external");
      });
    });
  }

  test("an ingress class that creates nothing in AWS is rendered the same way", () => {
    for (const className of ["nginx", "traefik", ""]) {
      const ingress = render(
        "--set",
        "ingress.enabled=true",
        "--set-string",
        `ingress.className=${className}`,
      ).find((doc) => doc.kind === "Ingress" && openbot(doc));
      const annotations = ingress?.metadata.annotations ?? {};
      expect(
        Object.keys(annotations).filter((key) => APN_KEY.test(key)),
      ).toEqual([]);
    }
  });

  test("a Service that is not a load balancer renders no annotations at all", () => {
    for (const type of ["ClusterIP", "NodePort"]) {
      const service = surfaces[1].find(
        render("--set-string", `server.service.type=${type}`),
      );
      expect(service?.spec?.type).toBe(type);
      expect(service?.metadata.annotations).toBeUndefined();
    }
  });
});
