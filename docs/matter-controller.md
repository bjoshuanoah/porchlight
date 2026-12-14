# Matter controller

PORCH-185 uses the hub-side matter.js `ServerNode` controller. Device discovery stays in the existing DNS-SD scan; confirming a Matter candidate sends its 11-digit pairing code to the hub's discovery-confirm operation. The code is passed to matter.js for commissioning and is never written to `discovery_credentials` or the device record. The controller performs PASE, SDK attestation checks, fabric certificate issuance, and CASE setup; QR parsing and BLE/soft-AP onboarding are not part of this path.

## Commands

The device command endpoint uses `turnOn`, `turnOff`, and `setLevel:<0-254>` for Matter lights. Brightness is expressed as Matter Level Control's 0–254 level, and every write is confirmed by reading the updated attributes back from the hub-side peer.

## Hub storage and fabric custody

The server stores matter.js state below `<Porchlight home>/matter/porchlight-controller` (the controller's matter.js storage namespace). The `matter` directory is created with owner-only `0700` permissions; the SDK stores its fabric authority material and commissioned peer state there. The controller binding persisted on a Porchlight device is its stable matter.js peer ID, allowing the adapter to rehydrate commissioned peers after a process restart.

This repository does not yet provide a dedicated encrypted backup/restore workflow for the Matter directory. Backups of this path must be encrypted and access-controlled outside the Matter service; do not copy fabric keys into application databases or cloud storage. If the fabric keys are lost, the recovery path is to reset/recommission every device onto a newly created Porchlight fabric. The device's other fabrics are not intentionally removed by a new Porchlight commissioning.

## Production prerequisite

Set `PORCHLIGHT_MATTER_VENDOR_ID` to Porchlight's CSA-assigned vendor ID before commissioning. The controller refuses to start without a non-test vendor ID; it must never create a production fabric with matter.js's test vendor ID. The repository and PORCH-185 directive do not supply Porchlight's assigned ID.

## Verification boundary

The co-located adapter contract tests use a fake peer and prove the plugin contract, transient-code handling, state read-back, report forwarding, and cleanup logic. They do not prove interoperability with a physical device, HomeKit coexistence, remote-add through the production tunnel, or WAN-disconnected commissioning. Those checks require a deployed Porchlight hub and Matter hardware; no such fixture or deployment credentials are configured in this repository.
