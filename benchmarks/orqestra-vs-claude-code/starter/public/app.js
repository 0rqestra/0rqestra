// The page: shows the list, adds items, ticks them off and removes them through the API.
const list = document.querySelector("#items");
const count = document.querySelector("#count");

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  return res.status === 204 ? null : res.json();
}

function render(items) {
  list.replaceChildren(...items.map((item) => {
    const li = document.createElement("li");
    li.dataset.id = String(item.id);
    li.classList.toggle("done", item.done);
    const box = Object.assign(document.createElement("input"), { type: "checkbox", className: "toggle", checked: item.done });
    box.addEventListener("change", () => api("PATCH", `/api/items/${item.id}`, { done: box.checked }).then(load));
    const text = Object.assign(document.createElement("span"), { className: "text", textContent: item.text });
    const remove = Object.assign(document.createElement("button"), { type: "button", className: "remove", textContent: "Remove" });
    remove.addEventListener("click", () => api("DELETE", `/api/items/${item.id}`).then(load));
    li.append(box, text, remove);
    return li;
  }));
  const left = items.filter((item) => !item.done).length;
  count.textContent = `${left} items left`;
}

async function load() {
  render(await api("GET", "/api/items"));
}

document.querySelector("#add").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#text");
  await api("POST", "/api/items", { text: input.value });
  input.value = "";
  await load();
});

load();
