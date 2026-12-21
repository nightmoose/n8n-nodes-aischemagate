# @nightmoose/n8n-nodes-aischemagate

An [n8n](https://n8n.io) community node for [AISchemaGate](https://www.aischemagate.com) and [DataContractGate](https://datacontractgate.com): validate and repair LLM JSON output, and validate pipeline records, against a contract before they ship.

## Installation

In n8n, go to **Settings -> Community Nodes -> Install**, and install `@nightmoose/n8n-nodes-aischemagate`.

For a manual install into a self-hosted n8n instance:

```bash
npm install @nightmoose/n8n-nodes-aischemagate
```

See the [n8n community nodes documentation](https://docs.n8n.io/integrations/community-nodes/installation/) for details.

## Credentials

This node uses the **AISchemaGate API** credential type:

| Field | Description |
| --- | --- |
| API Key | Create a key under Account -> API keys at `https://app.datacontractgate.com/account`. Keys start with `cg_live_`. |
| Base URL | Defaults to `https://api.datacontractgate.com`. Override only for a self-hosted gateway. |

The credential authenticates every request with an `X-Api-Key` header and is tested against `GET /contracts`.

## Operations

### Validate Output

Checks one LLM response's JSON output against an AISchemaGate contract. Calls `POST /egress/{contractId}`.

- **Contract ID** - contract name or UUID.
- **AI Output** - the LLM step's raw text output. A markdown code fence (with or without a `json` tag) is stripped automatically, and a JSON object embedded in surrounding prose is extracted if needed.
- **On Failure** - `fail` (default), `block`, or `tag`.
- **Contract Version** - optional; leave blank for the latest stable version.
- **Dry Run** - check without writing an audit row, a quarantine row, or usage.
- **Halt On Failure** - stop the workflow when the output fails the contract.

Returns `passed`, `violations`, `violations_summary`, `repair_instructions`, and `payload` (`null` on any failure, regardless of disposition).

### Validate + Auto-Repair

The same check as Validate Output, plus loop-control output for retrying a failing LLM step. It does not call an LLM itself - it hands you a ready-to-send `repair_prompt` and the flags to drive a retry loop:

- **Attempt Number** / **Max Repair Attempts** - control `should_retry`, `next_attempt_number`, and `retries_remaining`.
- **Original Prompt** - optional; included as context in `repair_prompt`.

Wire `should_retry` into an **If** node: when true, send `repair_prompt` to your AI Agent / LLM node and loop back into this node with `Attempt Number` set to `next_attempt_number`; when false, continue with `payload` (on a pass) or handle the final failure.

### Validate Record

Checks one pipeline record against a DataContractGate contract. Calls `POST /v1/ingest/{contractId}`.

- **Record** - one JSON object, as text.
- **Idempotency Key** - optional; map a stable ID so a workflow retry does not quarantine the same record twice.
- **Contract Version**, **Dry Run**, **Halt On Failure** - as above.

Returns `passed`, `quarantine_id`, `violations`, `violations_summary`, and `payload` (`null` on failure).

## Example: an AI Agent auto-repair loop

1. **AI Agent** generates JSON output.
2. **AISchemaGate** (`Validate + Auto-Repair`, Attempt Number = `1`) checks it against your contract.
3. **If** `should_retry` is `true`:
   - Map `repair_prompt` into the AI Agent's next message.
   - Loop back into the AISchemaGate node with Attempt Number = `{{ $json.next_attempt_number }}`.
4. **If** `should_retry` is `false`:
   - On `passed = true`, continue the workflow with `payload`.
   - On `passed = false`, route to your failure handling (e.g. alerting, a dead-letter queue).

## Links

- [AISchemaGate](https://www.aischemagate.com)
- [DataContractGate](https://datacontractgate.com)
- [ContractGate on GitHub](https://github.com/nightmoose/contractgate)

## License

[MIT](LICENSE)
