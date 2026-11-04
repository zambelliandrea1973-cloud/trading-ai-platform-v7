type DeviceContact = { deviceId: string; status: string; lastSeenAt: string | null };

/** A different online PC must never hide a failure of the selected one. */
export function selectedBrokerContact(
  data: { selectedDeviceId?: string | null; devices: DeviceContact[] } | undefined,
  now: number,
) {
  const paired = data?.devices.filter(device => device.status === "paired") ?? [];
  const device = data?.selectedDeviceId
    ? paired.find(item => item.deviceId === data.selectedDeviceId)
    : paired.length === 1 ? paired[0] : undefined;
  const at = device?.lastSeenAt ? Date.parse(device.lastSeenAt) : NaN;
  const age = now - at;
  return { device, at: Number.isFinite(at) ? device?.lastSeenAt : null,
    fresh: Number.isFinite(age) && age >= 0 && age < 30_000 };
}
