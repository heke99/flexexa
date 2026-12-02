import type { CustomerVehiclePage } from "@/lib/customer-vehicles";

export type VehicleSelection = { accountId: string; accountName: string } & (
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; vehicles: CustomerVehiclePage; paging?: true; pageError?: string }
);

export function CustomerVehiclesPanel({ selection, retry, loadMore }: {
  selection: VehicleSelection;
  retry: () => void;
  loadMore: (page: CustomerVehiclePage) => void;
}) {
  return <section id="account-vehicles" aria-labelledby="account-vehicles-title"
    aria-busy={selection.status === "loading" || (selection.status === "ready" && selection.paging === true)}>
    <h2 id="account-vehicles-title">Mina fordon</h2>
    <p>{selection.accountName}</p>
    {selection.status === "loading" && <p role="status">Hämtar fordon …</p>}
    {selection.status === "error" && <>
      <p role="status">{selection.message}</p>
      <button type="button" className="button" onClick={retry}>Försök igen</button>
    </>}
    {selection.status === "ready" && (selection.vehicles.items.length === 0 ? <p>Det finns inga fordon att visa på kontot.</p> : <>
      <ul>{selection.vehicles.items.map(vehicle => <li key={vehicle.id}>
        <strong>{vehicle.plate}</strong> · {vehicle.country} · {vehicle.verified_at ? "Verifierad" : "Behöver verifieras"}
      </li>)}</ul>
      {selection.pageError && <p role="status">{selection.pageError}</p>}
      {selection.vehicles.nextCursor && <button type="button" className="button" disabled={selection.paging}
        onClick={() => loadMore(selection.vehicles)}>
        {selection.paging ? "Hämtar fler fordon …" : "Visa fler fordon"}
      </button>}
    </>)}
  </section>;
}
