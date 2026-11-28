// Avisos push al instante (sin esperar 15 minutos):
// - Reservas del portal: al dueño y a la cuenta de ventas, cuando un cliente pide fecha o cotización, o acepta/no acepta un precio.
// - Trabajos: a los lectores (ej. ventas) cuando se agenda o cambia un trabajo.
// Se mandan como "data" para que la app arme el aviso y no lo repita la revisión de cada 15 minutos.
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();

exports.avisarCambioTrabajo = onDocumentWritten(
  "users/{uid}/trabajos/{id}",
  async (event) => {
    const antes = event.data.before.exists ? event.data.before.data() : null;
    const despues = event.data.after.exists ? event.data.after.data() : null;
    if (!despues) return; // borrado: no avisamos por ahora

    // Ignora cambios que no son del usuario (ej. solo el campo "actualizado")
    const campos = ["titulo", "fecha", "horaInicio", "cliente", "precio", "anticipo", "pagado", "borrado"];
    const cambio = !antes || campos.some((c) => JSON.stringify(antes[c]) !== JSON.stringify(despues[c]));
    if (!cambio) return;

    const { uid } = event.params;
    await enviar(uid, ["lector"], {
      tipo: "trabajo",
      titulo: antes ? "✏️ Trabajo cambiado" : "📅 Nuevo trabajo agendado",
      texto: `${despues.cliente || ""} · ${despues.titulo || "Trabajo"} · ${despues.fecha || ""}`,
      id: event.params.id,
    });
  }
);

const ESTADOS_AVISO = ["pendiente", "aceptada", "declinada"];
exports.avisarReserva = onDocumentWritten(
  "users/{uid}/reservas/{id}",
  async (event) => {
    const antes = event.data.before.exists ? event.data.before.data() : null;
    const r = event.data.after.exists ? event.data.after.data() : null;
    if (!r || !ESTADOS_AVISO.includes(r.estado)) return;
    if (antes && antes.estado === r.estado) return; // solo cuando cambia de estado
    const moneda = r.moneda === "NIO" ? "C$" : "US$";
    const precio = `${moneda} ${Number(r.precio || 0).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
    const titulo = r.estado === "aceptada" ? "✅ Aceptaron tu precio"
      : r.estado === "declinada" ? "❌ No aceptaron el precio"
      : r.cotizar ? "💬 Te piden cotización" : "📅 Nueva reserva por aprobar";
    const quien = r.clienteNombre || r.marca || r.clienteEmail || "";
    const lineas = [`${quien} · ${r.fecha || ""}${r.estado === "pendiente" && r.cotizar ? "" : " · " + precio}`];
    if (r.notas) lineas.push(r.notas);
    await enviar(event.params.uid, ["dueno", "lector"], {
      tipo: "reserva", titulo, texto: lineas.join("\n"), id: event.params.id, estado: r.estado,
    });
  }
);

/** Manda el aviso a los teléfonos registrados con ese rol y borra los que ya no sirven. */
async function enviar(uid, roles, data) {
  const db = getFirestore();
  const snap = await db.collection("users").doc(uid).collection("tokens").where("rol", "in", roles).get();
  const docs = snap.docs.filter((d) => d.get("token"));
  if (docs.length === 0) return;
  const resp = await getMessaging().sendEachForMulticast({
    tokens: docs.map((d) => d.get("token")),
    data,
    android: { priority: "high" },
  });
  const malos = [];
  resp.responses.forEach((x, i) => {
    if (!x.success && x.error && x.error.code === "messaging/registration-token-not-registered") malos.push(docs[i].ref);
  });
  await Promise.all(malos.map((ref) => ref.delete()));
}
