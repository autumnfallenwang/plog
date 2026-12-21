# Changelog

All notable changes are listed here, one section per release. Versions follow [semantic versioning](https://semver.org/); 0.x until the v1 commands settle.

## Unreleased

- `conn add | list | show | validate | delete` and `token get | decode | validate` (M3): profiles in `~/.plog/` (moved by `PLOG_HOME` or `--home`), secrets from `PLOG_<NAME>_…` variables, `--from-file` for pctl's connection files, each credential checked against the tenant, `token get --scopes`, and the `config` help topic.
- Scaffold (M2): `plog --help`, every v0.1 command's help at three levels and as JSON, `plog help <topic>`, errors that teach. The commands themselves are not built yet.
- Repository, design and decisions ([docs/progress.md](docs/progress.md)).
