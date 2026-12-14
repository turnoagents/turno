# Contributing to Turno

Thanks for helping. Turno is in private beta and moves fast, so a short conversation first saves
everyone time.

## Issues

- **Bugs:** open a [bug report](https://github.com/turnoagents/turno/issues/new?template=bug.yml) with
  what you did, what you expected and what you saw. Remove keys, tokens and personal data first.
- **Ideas:** open a [feature request](https://github.com/turnoagents/turno/issues/new?template=feature.yml)
  describing the job you want done, not only the solution.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).

## Pull requests

1. Open an issue first for anything larger than a small fix, so we can agree on the approach.
2. Keep the change focused; one topic per pull request.
3. Run the checks before you push:
   ```bash
   bun install
   bun run typecheck
   bun run lint
   bun run test
   ```
4. Contributions require the [Contributor License Agreement](CLA.md); by opening a pull request you
   agree to it.

## License

Turno is licensed under the [AGPL-3.0](LICENSE), with a [commercial license](COMMERCIAL-LICENSE.md)
available. The Turno name and logo follow [TRADEMARK.md](TRADEMARK.md).
