// How often the network of the device changed. A browser tells when it goes, comes back or becomes another one, Node tells nothing
let changes = 0;

const changed = () => {
  changes++;
};
type Listens = { addEventListener?: (name: string, listener: () => void) => void };

const page = globalThis as Listens & { navigator?: { connection?: Listens & { type?: string } } };
const connection = page.navigator?.connection;
let type = connection?.type;

page.addEventListener?.("offline", changed);
page.addEventListener?.("online", changed);

// It also tells every new guess of the speed, only from Wi-Fi to mobile and back is another network
connection?.addEventListener?.("change", () => {
  if (connection.type !== type) {
    type = connection.type;
    changed();
  }
});

// How long ago somebody was heard. It looks at two clocks: the one that never jumps stands still on some devices that sleep, the one on the wall goes on
// What was heard on another network says nothing about the one there is now
export class Quiet {
  private steadyAt = -Infinity;
  private wallAt = -Infinity;
  private on = changes;

  heard() {
    this.steadyAt = performance.now();
    this.wallAt = Date.now();
    this.on = changes;
  }

  ms(): number {
    return this.on === changes ? Math.max(performance.now() - this.steadyAt, Date.now() - this.wallAt) : Infinity;
  }
}
