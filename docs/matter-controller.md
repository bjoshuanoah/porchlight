# Matter controller

PORCH-185 uses the hub-side matter.js `ServerNode` controller. Device discovery stays in the existing DNS-SD scan; confirming a Matter candidate sends its 11-digit pairing code to the hub's discovery-confirm operation. The code is passed to matter.js for commissioning and is never written to `discovery_credentials` or the device record. The controller performs PASE, SDK attestation checks, fabric certificate issuance, and CASE setup; QR parsing and BLE/soft-AP onboarding are not part of this path.

## Device commands

The device command endpoint uses `turnOn`, `turnOff`, and `setLevel:<0-254>` for Matter lights. Brightness is expressed as Matter Level Control's 0–254 level, and every write is confirmed by reading the updated attributes back from the hub-side peer.

## Commissioning progress

While the hub runs a commissioning, each phase (`pairing`, `setting-up`, `confirming`, `confirmed`) publishes on the hub's live event channel as an ephemeral control-plane envelope (`type: "matter.commission.progress"`, carrying `homeId`, `candidateId`, the candidate's display fields, and the phase — never the pairing code). The hub never enters a phase exchange with the client: the app submits the code on the confirm route, renders the phases in family language as the envelope stream delivers them, and learns the outcome from the confirm response itself. The phase names are machine vocabulary; the app (apps/web `matter-progress.js`) maps them before rendering so PASE, CASE, attestation, and certificate words never reach an owner-facing surface. The typed Matter refusal classes (`E_MATTER_WRONG_CODE`, `E_MATTER_WINDOW_CLOSED`, `E_MATTER_UNREACHABLE`, …) map onto the confirm route's HTTP answers with their plain-language messages.

## Hub storage and fabric custody

The server stores matter.js state below `<Porchlight home>/matter/porchlight-controller` (the controller's matter.js storage namespace). The `matter` directory is created with owner-only `0700` permissions; the SDK stores its fabric authority material and commissioned peer state there. The controller binding persisted on a Porchlight device is its stable matter.js peer ID, allowing the adapter to rehydrate commissioned peers after a process restart.

### Encrypted backup and restore (the custody workflow)

`@porchlight/home` exports `exportFabricBackup({ storagePath, outFile, key })` and `restoreFabricBackup({ backupFile, storagePath, key })` (module `matter.backup.js`). A backup seals the controller storage directory into one file — AES-256-GCM, the key derived with scrypt from the operator's `PORCHLIGHT_MATTER_BACKUP_KEY` (16+ characters; short or absent keys refuse — fabric material never leaves the hub in the clear). The backup file carries a `PFAB1` magic header, a fresh random salt and IV per export, and an authenticated-ciphertext body with every storage file and its permissions; it is written atomically at mode `0600` and the restore refuses wrong keys, tampered bodies, and any path that would escape the storage directory. A restore replaces the storage directory via stage-and-swap (a crash never leaves a half-written tree; the aside copy is removed only after the swap). The Matter controller must be closed before a restore (`MatterAdapter.close()`); the next commission rehydrates the controller from the restored material, and the persisted `matter:<peerId>` device bindings stay valid because the commissioned peer records ride the backup.

The backup/restore primitives are hub-operator commands, not family-app surfaces: the workflow lives behind `PORCHLIGHT_MATTER_BACKUP_KEY` in the hub's own environment, and backup files must stay encrypted and access-controlled wherever the operator points `outFile` — never in an application database and never on any cloud surface.

### Lost-key recovery

If the hub's fabric material is lost with no backup, every commissioned device must be re-commissioned onto a newly created Porchlight fabric (the pairing code is demanded again each time). The devices' other fabrics are never intentionally removed by a Porchlight commissioning, so each device also stays functional on its other controllers. This is the documented worst case; holding an encrypted backup avoids it.

## Production prerequisite

Set `PORCHLIGHT_MATTER_VENDOR_ID` to Porchlight's CSA-assigned vendor ID before commissioning. The controller refuses to start without a non-test vendor ID; it must never create a production fabric with matter.js's test vendor ID. The repository and PORCH-185 directive do not supply Porchlight's assigned ID.

## Verification boundary

The co-located adapter contract tests use a fake peer and prove the plugin contract, transient-code handling, state read-back, report forwarding, and cleanup logic. They do not prove interoperability with a physical device, HomeKit coexistence, remote-add through the production tunnel, or WAN-disconnected commissioning. Those checks require a deployed Porchlight hub and Matter hardware; no such fixture or deployment credentials are configured in this repository.
