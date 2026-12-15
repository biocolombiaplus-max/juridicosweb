/**
 * Apps Script para juridicosweb.com — recibe cada lead/pago/seguimiento desde
 * el sitio (GOOGLE_SHEET_URL en index.html) y desde el panel admin.html, y lo
 * organiza en una sola hoja "📊 Control de Casos" que sirve como CRM completo:
 * quién pagó, quién no (para remarketing), cuándo vence el plazo legal de
 * 15 días hábiles, qué respondió la secretaría, y si toca tutela.
 *
 * INSTALACIÓN:
 *   1. Abre tu Google Sheet de casos → Extensiones → Apps Script.
 *   2. Reemplaza TODO el contenido por este archivo completo.
 *   3. Implementar → Nueva implementación → Tipo: Aplicación web.
 *      - Ejecutar como: Yo (tu cuenta)
 *      - Quién tiene acceso: Cualquier usuario
 *   4. Copia la URL que te da Google y pégala en index.html en
 *      GOOGLE_SHEET_URL, y en admin.html en SCRIPT_URL (debe ser la MISMA
 *      URL en ambos archivos — es un solo backend para todo).
 *   5. La primera vez que llegue un lead, este script crea automáticamente
 *      las hojas "📊 Control de Casos" y "Documentos Firmados" con
 *      encabezados y formato.
 *   6. IMPORTANTE — activa el recordatorio automático de 15 días:
 *      Apps Script → reloj (⏰ Activadores) → + Añadir activador →
 *      Función: revisarRecordatorios15Dias · Origen del evento: Basado en
 *      tiempo · Tipo: Temporizador de días · cada día, entre 7 y 8 a.m.
 *      Sin este paso, los recordatorios y la marca automática de tutela por
 *      falta de respuesta NO se ejecutan — todo lo demás sí funciona igual.
 *   7. IMPORTANTE — activa la campaña automática de remarketing por correo
 *      (a quien llenó datos y no ha pagado): en el editor de Apps Script,
 *      arriba selecciona la función instalarTriggersRemarketing en el menú
 *      desplegable y dale ▶ Ejecutar, UNA SOLA VEZ. Con eso queda enviando
 *      solo, dos veces al día (mañana y tarde), sin que tengas que hacer
 *      nada más. También puedes lanzar un envío inmediato cuando quieras
 *      con el botón "Enviar campaña ahora" del panel admin.
 */

var SHEET_CASOS = '📊 Control de Casos';
var SHEET_FIRMADOS = 'Documentos Firmados';
var SHEET_VISITAS = '📈 Visitas';
var COLUMNAS_VISITAS = ['Fecha', 'Fuente', 'UTM Source', 'UTM Medium', 'UTM Campaign', 'UTM Content', 'Dispositivo', 'Referrer', 'Pagina'];
var CARPETA_DRIVE_FIRMAS = 'JuridicosWeb - Documentos Firmados'; // se crea sola en tu Drive

// Hoja externa (la que tú administras) con el correo oficial de radicación de
// cada ciudad/organismo de tránsito. Debe tener una columna con "Ciudad" (o
// "Municipio"/"Organismo") y otra con "Correo" (o "Email") — el nombre exacto
// no importa, esta función busca por lo que contenga esas palabras.
var SHEET_ID = '1Daz4jD6npJ1TYa4g4CrfFWWdoxEmCwV48r7wZREAV8g'; // Hoja principal de casos
var CORREOS_RADICACION_SHEET_ID = '1RB8EfYBtsn3zZ2BayYxJjD8p7w3M7ElGGqFazcnhObU';

var VALOR_SALDO_DIFERIDO = 95500; // lo que falta pagar por multa en el Plan Pago al Eliminar
var DIAS_HABILES_RESPUESTA = 15;  // Art. 14 CPACA
var VALOR_TUTELA = 45000; // se cobra SOLO si la tutela resulta positiva — es la garantía
var WHATSAPP_DESPACHO = '573159318400';
var EMAIL_DESPACHO = 'juridicoswebcasos@gmail.com';
var FIRMAR_BASE_URL = 'https://juridicosweb.com/firmar.html';

// Encabezados de la hoja principal, en el orden en que se ven — un solo
// caso (cliente) por fila, se actualiza en el sitio (nunca se duplica).
// IMPORTANTE: si agregas columnas nuevas, ponlas siempre AL FINAL de este
// arreglo — el orden aquí debe coincidir con el orden real de columnas en la
// hoja, y asegurarColumnas() solo AGREGA columnas nuevas al final, nunca
// reordena las existentes.
var COLUMNAS_CASOS = [
  'Fecha', 'Nombres', 'Apellidos', 'Cédula', 'Placa', 'WhatsApp', 'Email',
  'Dirección', 'Ciudad', 'Departamento', 'Plan', 'Multas Seleccionadas',
  'Monto Total', 'Estado de Pago', 'Pago OK', 'Saldo Pendiente',
  'Saldo Pagado', 'Fuente', 'Multas Reportadas', 'Tiene Captura SIMIT',
  'Autorizar', 'Doc Enviado', 'Fecha Radicación', 'Fecha Límite 15d',
  'Respuesta Secretaría', 'Fecha Respuesta', 'Tutela Requerida',
  'Tutela Enviada', 'Recordatorio Enviado', 'Cerrado', 'Notas',
  'Firmado', 'Enlace PDF Firmado',
  'Tutela Firmada', 'Enlace PDF Tutela', 'Tutela Valor', 'Resultado Tutela', 'Tutela Pagada',
  'Remarketing Envíos', 'Remarketing Última Fecha', 'Remarketing Activo',
  'Etapa Manual', 'Comprobante Nequi',
  'Link Firma Enviado', 'Fecha Link Firma',
];

var COLUMNAS_FIRMADOS = [
  'Fecha', 'Nombres', 'Apellidos', 'Cédula', 'Email', 'WhatsApp',
  'Secretarías', 'Enlace del archivo en Drive', 'Canal de radicación',
];

// Lectura pública de los casos para admin.html y firmar.html — pasa por
// esta MISMA implementación web (ya desplegada como "Cualquiera" puede
// llamarla), así que no depende para nada de cómo esté configurado
// "Compartir" en la hoja de cálculo. Si alguna vez la lectura directa del
// Sheet vuelve a fallar por permisos, esta vía siempre funciona porque usa
// el mismo mecanismo que ya usa guardarLead() para escribir.
function doGet(e) {
  try {
    var accion = e.parameter.accion;
    var cb = e.parameter.callback || '';
    if (accion === 'listar_casos') {
      var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
      var valores = hoja.getDataRange().getValues();
      if (valores.length < 2) return respuestaJsonp({ ok: true, casos: [] }, cb);
      var encabezados = valores[0];
      var casos = valores.slice(1)
        .filter(function (fila) { return fila.some(function (v) { return v !== ''; }); })
        .map(function (fila) {
          var obj = {};
          encabezados.forEach(function (h, i) {
            var v = fila[i];
            // Normaliza fechas (vienen como objeto Date real de Sheets) y
            // booleanos, para que el frontend reciba siempre texto plano
            // igual a como lo esperaba con el método anterior.
            if (v instanceof Date) obj[h] = Utilities.formatDate(v, 'GMT-5', 'yyyy-MM-dd HH:mm:ss');
            else if (v === true) obj[h] = 'TRUE';
            else if (v === false) obj[h] = 'FALSE';
            else obj[h] = v;
          });
          return obj;
        });
      return respuestaJsonp({ ok: true, casos: casos }, cb);
    }
    // Un solo lugar para ver TODOS los PDF firmados y dónde quedaron
    // guardados (carpeta de Drive), sin tener que abrir caso por caso.
    if (accion === 'listar_firmados') {
      var hojaFirmados = obtenerOCrearHoja(SHEET_FIRMADOS, COLUMNAS_FIRMADOS);
      var valoresF = hojaFirmados.getDataRange().getValues();
      if (valoresF.length < 2) return respuestaJsonp({ ok: true, documentos: [] }, cb);
      var encabezadosF = valoresF[0];
      var documentos = valoresF.slice(1)
        .filter(function (fila) { return fila.some(function (v) { return v !== ''; }); })
        .map(function (fila) {
          var obj = {};
          encabezadosF.forEach(function (h, i) {
            var v = fila[i];
            if (v instanceof Date) obj[h] = Utilities.formatDate(v, 'GMT-5', 'yyyy-MM-dd HH:mm:ss');
            else if (v === true) obj[h] = 'TRUE';
            else if (v === false) obj[h] = 'FALSE';
            else obj[h] = v;
          });
          return obj;
        })
        .reverse(); // los más recientes primero
      return respuestaJsonp({ ok: true, documentos: documentos, carpeta: CARPETA_DRIVE_FIRMAS }, cb);
    }
    // ── Listar asesores del bufete ──────────────────────────────────────
    if (accion === 'listar_asesores') {
      var sh = SpreadsheetApp.openById(SHEET_ID).getSheetByName('Asesores');
      if (!sh || sh.getLastRow() < 2) return respuestaJsonp({ ok: true, asesores: [] }, cb);
      var vals = sh.getDataRange().getValues();
      var enc  = vals[0];
      var asesores = vals.slice(1).filter(function(r){ return r[0]; }).map(function(r){
        var o = {}; enc.forEach(function(h,i){ o[h] = r[i]; }); return o;
      });
      return respuestaJsonp({ ok: true, asesores: asesores }, cb);
    }
    // ── Listar casos de éxito ───────────────────────────────────────────
    if (accion === 'listar_casos_exito') {
      var sh2 = SpreadsheetApp.openById(SHEET_ID).getSheetByName('CasosExito');
      if (!sh2 || sh2.getLastRow() < 2) return respuestaJsonp({ ok: true, casos: [] }, cb);
      var vals2 = sh2.getDataRange().getValues();
      var enc2  = vals2[0];
      var casos2 = vals2.slice(1).filter(function(r){ return r[0]; }).map(function(r){
        var o = {}; enc2.forEach(function(h,i){ o[h] = r[i]; }); return o;
      });
      return respuestaJsonp({ ok: true, casos: casos2 }, cb);
    }
    // ── Listar visitas (para analítica de campaña) ─────────────────────
    if (accion === 'listar_visitas') {
      var hv = obtenerOCrearHoja(SHEET_VISITAS, COLUMNAS_VISITAS);
      if (!hv || hv.getLastRow() < 2) return respuestaJsonp({ ok: true, visitas: [] }, cb);
      var valsV = hv.getDataRange().getValues();
      var encV  = valsV[0];
      var visitas = valsV.slice(1).filter(function(r){ return r[0]; }).map(function(r){
        var o = {}; encV.forEach(function(h,i){
          var v = r[i];
          o[h] = (v instanceof Date) ? Utilities.formatDate(v, 'GMT-5', 'yyyy-MM-dd HH:mm:ss') : v;
        }); return o;
      });
      return respuestaJsonp({ ok: true, visitas: visitas }, cb);
    }
    return respuestaJsonp({ ok: false, error: 'Acción GET no reconocida: ' + accion }, cb);
  } catch (err) {
    return respuestaJsonp({ ok: false, error: String(err) }, cb);
  }
}

function doPost(e) {
  try {
    var datos = JSON.parse(e.postData.contents);
    switch (datos._accion || datos.accion) {
      case 'confirmar_pago':      return actualizarEstadoPago(datos);
      case 'autorizar_documento': return autorizarDocumento(datos);
      case 'marcar_enviado':      return marcarEnviado(datos);
      case 'marcar_respuesta':    return marcarRespuesta(datos);
      case 'marcar_saldo_pagado': return marcarSaldoPagado(datos);
      case 'marcar_tutela_enviada': return marcarTutelaEnviada(datos);
      case 'cerrar_caso':         return cerrarCaso(datos);
      case 'radicar_documento':   return manejarRadicacion(datos);
      case 'enviar_documento_correo': return enviarDocumentoCorreo(datos);
      case 'marcar_firmado':      return marcarFirmado(datos);
      case 'resetar_firma':       return resetarFirma(datos);
      case 'reenviar_firmado':    return reenviarFirmado(datos);
      case 'radicar_por_correo':  return radicarPorCorreo(datos);
      case 'link_firma_enviado':   return marcarLinkFirmaEnviado(datos);
      case 'enviar_recordatorio_manual': return enviarRecordatorioManual(datos);
      case 'activar_tutela':      return activarTutela(datos);
      case 'marcar_tutela_firmada': return marcarTutelaFirmada(datos);
      case 'marcar_tutela_resultado': return marcarTutelaResultado(datos);
      case 'marcar_tutela_pagada': return marcarTutelaPagada(datos);
      case 'guardar_multas':      return guardarMultasEstructuradas(datos);
      case 'completar_datos_cliente': return completarDatosCliente(datos);
      case 'agregar_correo_radicacion': return agregarCorreoRadicacion(datos);
      case 'enviar_remarketing_ahora': return enviarRemarketingMasivo();
      case 'buscar_caso_telefono': return buscarCasoPorTelefono(datos);
      case 'guardar_mensaje_ia':  return guardarMensajeIA(datos);
      case 'obtener_historial_ia': return obtenerHistorialIA(datos);
      // ── Contenido Web: Asesores ──────────────────────────────────────
      case 'guardar_asesor':      return guardarAsesorEnSheet(datos);
      case 'eliminar_asesor':     return eliminarFilaPorId('Asesores', datos.id);
      // ── Contenido Web: Casos de Éxito ────────────────────────────────
      case 'guardar_caso':        return guardarCasoExitoEnSheet(datos);
      case 'eliminar_caso':       return eliminarFilaPorId('CasosExito', datos.id);
      // ── Envío de correo campaña ──────────────────────────────────────
      case 'enviar_correo':       return enviarCorreoCampana(datos);
      case 'test_campana':        return respuestaJson({ ok: true, gasOk: true, version: '2026-10' });
      case 'guardar_compromiso_garantia': return guardarCompromisoGarantia(datos);
      case 'registrar_pago_nequi':  return registrarPagoNequi(datos);
      case 'mover_etapa':           return moverEtapaManual(datos);
      case 'notificar_comprobante_nequi': return notificarComprobanteNequi(datos);
      // ── Sync campaña entre dispositivos ─────────────────────────────
      case 'sync_campana_save':   return syncCampanaSave(datos);
      case 'sync_campana_load':   return syncCampanaLoad();
      // ── ePayco sesión de pago ────────────────────────────────────────
      case 'epayco_sesion':       return crearSesionEpayco(datos);
      // ── Tracking de visitas al sitio ─────────────────────────────────
      case 'registrar_visita':    return registrarVisita(datos);
      // ── Diagnóstico y control de Brevo ───────────────────────────────
      case 'brevo_diagnostico':   return brevoDiagnostico();
      case 'brevo_reset_contador': return brevoResetContadorGas();
      case 'extraer_simit':       return extraerDatosSimit(datos);
      case 'consultar_simit':     return consultarSimitCedula(datos);
      default:                    return guardarLead(datos);
    }
  } catch (err) {
    return respuestaJson({ ok: false, error: String(err) });
  }
}

// ───────────────────────── tracking de visitas ────────────────────────────────

function registrarVisita(datos) {
  try {
    var hoja = obtenerOCrearHoja(SHEET_VISITAS, COLUMNAS_VISITAS);
    hoja.appendRow([
      new Date(),
      datos.fuente       || 'directo',
      datos.utm_source   || '',
      datos.utm_medium   || '',
      datos.utm_campaign || '',
      datos.utm_content  || '',
      datos.dispositivo  || '',
      datos.referrer     || '',
      datos.pagina       || '/'
    ]);
    return respuestaJson({ ok: true });
  } catch(e) {
    return respuestaJson({ ok: false, error: String(e) });
  }
}

// ───────────────────────── crear / actualizar el caso ─────────────────────────

function guardarLead(datos) {
  // Normalizar tipo/valor → cedula o placa (landing envía {tipo,valor} en vez de cedula/placa directos)
  if (datos.valor && datos.tipo) {
    if (datos.tipo === 'cedula' && !datos.cedula) datos.cedula = datos.valor;
    if (datos.tipo === 'placa'  && !datos.placa)  datos.placa  = datos.valor;
  }
  // Normalizar campo 'correo' → 'email'
  if (datos.correo && !datos.email) datos.email = datos.correo;

  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email, datos.whatsapp);
  var esDiferido = /Adelanto/i.test(datos.plan || '');
  // Si el caso llega ya pagado (ej. cliente de WhatsApp registrado a mano
  // desde el panel, que confirmó el pago por fuera de la página), lo
  // reflejamos de una vez — así no queda perdido en "Remarketing".
  var yaPago = /pagad/i.test(datos.estadoPago || '');

  // Si ya existe un caso reciente de este cliente (por cédula o correo), lo
  // actualizamos en vez de duplicar — así "Clientes" y "Remarketing" quedan
  // siempre con una sola fila por persona.
  if (fila !== -1) {
    var valoresUpd = {
      'Nombres': datos.nombres, 'Apellidos': datos.apellidos, 'Placa': datos.placa,
      'WhatsApp': datos.whatsapp, 'Email': datos.email, 'Dirección': datos.direccion,
      'Ciudad': datos.ciudad, 'Departamento': datos.dpto, 'Plan': datos.plan,
      'Multas Seleccionadas': datos.multasSeleccionadas, 'Monto Total': datos.montoTotal,
      'Estado de Pago': datos.estadoPago || 'PENDIENTE', 'Fuente': datos.fuente,
      'Multas Reportadas': datos.multasReportadas,
      'Tiene Captura SIMIT': datos.capturaSimitBase64 ? 'Sí' : 'No',
    };
    if (yaPago) {
      valoresUpd['Pago OK'] = 'TRUE';
      if (esDiferido) valoresUpd['Saldo Pendiente'] = VALOR_SALDO_DIFERIDO * (Number(datos.multasSeleccionadas) || 1);
    }
    escribirFila(hoja, fila, valoresUpd);
    aplicarFormatoCondicional(hoja);
    return respuestaJson({ ok: true, actualizado: true });
  }

  var fila_ = {};
  fila_['Fecha'] = datos.fechaLead || new Date().toLocaleString('es-CO');
  fila_['Nombres'] = datos.nombres || '';
  fila_['Apellidos'] = datos.apellidos || '';
  fila_['Cédula'] = datos.cedula || '';
  fila_['Placa'] = datos.placa || '';
  fila_['WhatsApp'] = datos.whatsapp || '';
  fila_['Email'] = datos.email || '';
  fila_['Dirección'] = datos.direccion || '';
  fila_['Ciudad'] = datos.ciudad || '';
  fila_['Departamento'] = datos.dpto || '';
  fila_['Plan'] = datos.plan || '';
  fila_['Multas Seleccionadas'] = datos.multasSeleccionadas || '';
  fila_['Monto Total'] = datos.montoTotal || '';
  fila_['Estado de Pago'] = datos.estadoPago || 'PENDIENTE';
  fila_['Pago OK'] = yaPago ? 'TRUE' : 'FALSE';
  fila_['Saldo Pendiente'] = esDiferido ? VALOR_SALDO_DIFERIDO * (Number(datos.multasSeleccionadas) || 1) : '';
  fila_['Saldo Pagado'] = 'FALSE';
  fila_['Fuente'] = datos.fuente || '';
  fila_['Multas Reportadas'] = datos.multasReportadas || '';
  fila_['Tiene Captura SIMIT'] = datos.capturaSimitBase64 ? 'Sí' : 'No';
  fila_['Autorizar'] = 'FALSE';
  fila_['Doc Enviado'] = 'FALSE';
  fila_['Tutela Requerida'] = 'FALSE';
  fila_['Tutela Enviada'] = 'FALSE';
  fila_['Recordatorio Enviado'] = 'FALSE';
  fila_['Cerrado'] = 'FALSE';
  fila_['Firmado'] = 'FALSE';
  fila_['Remarketing Envíos'] = 0;
  fila_['Remarketing Activo'] = 'TRUE';

  hoja.appendRow(COLUMNAS_CASOS.map(function (c) { return fila_[c] !== undefined ? fila_[c] : ''; }));
  aplicarFormatoCondicional(hoja);
  return respuestaJson({ ok: true });
}

// Pago aprobado (automático desde Wompi, o manual desde el panel) — busca la
// fila del cliente y la actualiza, nunca crea una fila nueva.
function actualizarEstadoPago(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso de este cliente' });

  var valores = {};
  valores['Estado de Pago'] = datos.estadoPago || 'PAGADO';
  valores['Pago OK'] = 'TRUE';
  if (datos.montoTotal) valores['Monto Total'] = datos.montoTotal;
  if (datos.plan) valores['Plan'] = datos.plan;

  // El plan puede venir corregido desde el panel (el cliente eligió uno en la
  // página pero terminó pagando otro) — recalculamos el saldo pendiente según
  // el plan definitivo, y lo limpiamos si ya no es el Plan Pago al Eliminar,
  // para no dejar un saldo fantasma de una corrección anterior.
  var plan = datos.plan || obtenerValorFila(hoja, fila, 'Plan');
  if (/Adelanto/i.test(plan || '')) {
    var n = Number(datos.multasSeleccionadas) || Number(obtenerValorFila(hoja, fila, 'Multas Seleccionadas')) || 1;
    valores['Saldo Pendiente'] = VALOR_SALDO_DIFERIDO * n;
  } else if (datos.plan) {
    valores['Saldo Pendiente'] = '';
    valores['Saldo Pagado'] = 'FALSE';
  }

  escribirFila(hoja, fila, valores);
  aplicarFormatoCondicional(hoja);

  // Notificación al admin por correo (WhatsApp se abre desde el cliente)
  try {
    var nombres = datos.nombres || obtenerValorFila(hoja, fila, 'Nombres');
    var apellidos = obtenerValorFila(hoja, fila, 'Apellidos');
    var whatsapp = obtenerValorFila(hoja, fila, 'WhatsApp');
    var numMultas = datos.multasSeleccionadas || '';
    var planInfo = datos.plan || '';
    var asunto = '🔔 Nuevo pago — ' + (nombres||'') + ' ' + (apellidos||'') + ' | JurídicosWeb';
    var cuerpo = 'Nuevo pago confirmado por Wompi:\n\n'
      + 'Cliente: ' + (nombres||'') + ' ' + (apellidos||'') + '\n'
      + 'Cédula: ' + (datos.cedula||'') + '\n'
      + 'WhatsApp: ' + (whatsapp||'') + '\n'
      + 'Plan: ' + planInfo + '\n'
      + 'Multas: ' + numMultas + '\n'
      + 'Estado: ' + (datos.estadoPago||'') + '\n\n'
      + '⚠️ Ingresar al SIMIT con la cédula del cliente y agregar los datos de las multas en el panel admin.\n\n'
      + 'Panel: https://biocolombiaplus-max.github.io/juridicosweb/admin.html';
    GmailApp.sendEmail(EMAIL_DESPACHO, asunto, cuerpo, { name: 'JurídicosWeb Pagos', replyTo: EMAIL_DESPACHO });
  } catch(e) { /* no rompe el flujo si falla el correo */ }

  return respuestaJson({ ok: true });
}

function autorizarDocumento(datos) {
  return actualizarPorCedula(datos, { 'Autorizar': 'TRUE' });
}

// El documento quedó radicado (ante la secretaría) — desde aquí arranca el
// reloj legal de 15 días hábiles (Art. 14 CPACA).
function marcarEnviado(datos) {
  var hoy = new Date();
  var limite = sumarDiasHabiles(hoy, DIAS_HABILES_RESPUESTA);
  return actualizarPorCedula(datos, {
    'Doc Enviado': 'TRUE',
    'Fecha Radicación': Utilities.formatDate(hoy, 'GMT-5', 'yyyy-MM-dd'),
    'Fecha Límite 15d': Utilities.formatDate(limite, 'GMT-5', 'yyyy-MM-dd'),
  });
}

// respuesta: 'positiva' | 'negativa' | 'sin_respuesta'
function marcarRespuesta(datos) {
  var valores = {
    'Respuesta Secretaría': datos.respuesta === 'positiva' ? 'Positiva'
      : datos.respuesta === 'negativa' ? 'Negativa' : 'Sin respuesta',
    'Fecha Respuesta': Utilities.formatDate(new Date(), 'GMT-5', 'yyyy-MM-dd'),
  };
  if (datos.respuesta === 'negativa' || datos.respuesta === 'sin_respuesta') {
    valores['Tutela Requerida'] = 'TRUE';
  }
  return actualizarPorCedula(datos, valores);
}

// El cliente del Plan Pago al Eliminar ya pagó el saldo restante — se
// considera el caso resuelto.
function marcarSaldoPagado(datos) {
  return actualizarPorCedula(datos, { 'Saldo Pagado': 'TRUE', 'Cerrado': 'TRUE' });
}

function marcarTutelaEnviada(datos) {
  return actualizarPorCedula(datos, { 'Tutela Enviada': 'TRUE' });
}

function cerrarCaso(datos) {
  var valores = { 'Cerrado': 'TRUE' };
  if (datos.notas) valores['Notas'] = datos.notas;
  return actualizarPorCedula(datos, valores);
}

function actualizarPorCedula(datos, valores) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email, datos.whatsapp);
  if (fila === -1) {
    // Si no existe, crear con guardarLead para que nunca falle
    guardarLead({ cedula: datos.cedula||'', email: datos.email||'', whatsapp: datos.whatsapp||'' });
    fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email, datos.whatsapp);
    if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso de este cliente' });
  }
  escribirFila(hoja, fila, valores);
  aplicarFormatoCondicional(hoja);
  return respuestaJson({ ok: true });
}

// Guarda el PDF/foto firmado en Drive (no en la hoja, para no volverla
// pesada) y además marca el caso como radicado — arranca el plazo de 15 días
// automáticamente, sin que el admin tenga que hacer nada más.
// IMPORTANTE: si datos.esPruebaMulta===true es una captura de pantalla del SIMIT
// (prueba documental), NO un Derecho de Petición firmado — solo se guarda en Drive
// en carpeta separada y NO se agrega a "Documentos Firmados" ni se arranca el plazo.
function manejarRadicacion(datos) {
  var enlace = '';
  if (datos.archivoBase64 && datos.archivoNombre) {
    // Las capturas SIMIT van a carpeta de pruebas, no a Documentos Firmados
    var nombreCarpeta = datos.esPruebaMulta
      ? 'JuridicosWeb - Capturas SIMIT'
      : CARPETA_DRIVE_FIRMAS;
    var carpeta = obtenerOCrearCarpeta(nombreCarpeta);
    var partes = datos.archivoBase64.split(',');
    var mime = (partes[0].match(/data:(.*);base64/) || [])[1] || 'application/pdf';
    var bytes = Utilities.base64Decode(partes[1] || partes[0]);
    var archivo = carpeta.createFile(Utilities.newBlob(bytes, mime, datos.archivoNombre));
    enlace = archivo.getUrl();
  }

  // Si es prueba/captura SIMIT: solo guardar en Drive, no tocar "Documentos Firmados"
  if (datos.esPruebaMulta) {
    // Guardar enlace de la captura en las notas del caso (opcional, no bloquea)
    if (enlace && datos.cedula) {
      try {
        var hojaCap = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
        var filaCap = buscarFilaPorCedulaOEmail(hojaCap, datos.cedula, datos.email);
        if (filaCap !== -1) {
          var notasActuales = obtenerValorFila(hojaCap, filaCap, 'Notas') || '';
          var notaCap = 'Captura SIMIT: ' + enlace;
          if (notasActuales.indexOf('Captura SIMIT') === -1) {
            escribirFila(hojaCap, filaCap, { 'Notas': (notasActuales ? notasActuales + '\n' : '') + notaCap });
          }
        }
      } catch (e) { /* no bloquea */ }
    }
    return respuestaJson({ ok: true, enlaceArchivo: enlace });
  }

  var hojaFirmados = obtenerOCrearHoja(SHEET_FIRMADOS, COLUMNAS_FIRMADOS);
  hojaFirmados.appendRow([
    new Date().toLocaleString('es-CO'), datos.nombres || '', datos.apellidos || '',
    datos.cedula || '', datos.email || '', datos.whatsapp || '',
    (datos.secretarias || []).join(', '), enlace, 'Por radicar',
  ]);

  marcarEnviado(datos); // arranca el plazo de 15 días en el caso principal
  return respuestaJson({ ok: true, enlaceArchivo: enlace });
}

// Envía el PDF del Derecho de Petición como archivo adjunto real al correo
// del cliente, apenas se confirma el pago — no depende de ningún servicio
// externo de terceros, usa el correo de Google directamente.
function enviarDocumentoCorreo(datos) {
  if (!datos.email || !datos.archivoBase64) {
    return respuestaJson({ ok: false, error: 'Falta email o archivo del documento' });
  }
  try {
    var partes = datos.archivoBase64.split(',');
    var mime = (partes[0].match(/data:(.*);base64/) || [])[1] || 'application/pdf';
    var bytes = Utilities.base64Decode(partes[1] || partes[0]);
    var nombreArchivo = datos.archivoNombre || 'DerechoPeticion.pdf';
    var blob = Utilities.newBlob(bytes, mime, nombreArchivo);

    var asunto = '📄 Tu Derecho de Petición está listo — JurídicosWeb';
    var cuerpo =
      'Hola ' + (datos.nombres || '') + ',\n\n' +
      '¡Gracias por confiar en JurídicosWeb! Adjunto a este correo encontrarás tu Derecho de Petición, listo para radicar.\n\n' +
      (datos.firmado
        ? 'Ya quedó firmado digitalmente — puedes radicarlo directamente.\n\n'
        : 'Fírmalo (a mano o desde la página) antes de radicarlo.\n\n') +
      'Cualquier duda, escríbenos por WhatsApp al +' + WHATSAPP_DESPACHO + '.\n\n' +
      'JurídicosWeb.com — Bufete Experto en Derecho de Tránsito';

    GmailApp.sendEmail(datos.email, asunto, cuerpo, { attachments: [blob], name: 'JurídicosWeb', replyTo: EMAIL_DESPACHO });
    return respuestaJson({ ok: true });
  } catch (err) {
    return respuestaJson({ ok: false, error: String(err) });
  }
}

// Se llama desde firmar.html apenas el cliente firma en su teléfono: sube el
// PDF firmado a Drive, guarda el enlace en el caso, y le manda el documento
// firmado por correo de una vez — el mismo camino tanto si firmó desde la
// página principal como si firmó desde este enlace remoto.
// Acepta datos.documentos = [{ciudad, archivoBase64, archivoNombre}, ...] —
// un cliente con multas en varias secretarías firma un Derecho de Petición
// independiente por cada una (misma firma, un PDF distinto por ciudad), y
// aquí se guarda cada uno por separado: una fila propia en "Documentos
// Firmados" por secretaría, para que radicarPorCorreo() le mande a cada
// una SOLO el suyo. Mantiene compatibilidad con el formato antiguo de un
// solo archivo (datos.archivoBase64) por si algo más viejo todavía lo usa.
function marcarFirmado(datos) {
  if (!datos.cedula) return respuestaJson({ ok: false, error: 'Falta la cédula del caso' });
  var documentos = Array.isArray(datos.documentos) && datos.documentos.length
    ? datos.documentos
    : (datos.archivoBase64 ? [{ ciudad: '', archivoBase64: datos.archivoBase64, archivoNombre: datos.archivoNombre }] : []);
  if (!documentos.length) return respuestaJson({ ok: false, error: 'Falta el archivo firmado' });

  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso de este cliente' });

  var nombres = datos.nombres || obtenerValorFila(hoja, fila, 'Nombres');
  var apellidos = obtenerValorFila(hoja, fila, 'Apellidos');
  var emailDestino = datos.email || obtenerValorFila(hoja, fila, 'Email');
  var whatsapp = obtenerValorFila(hoja, fila, 'WhatsApp');

  var carpeta = obtenerOCrearCarpeta(CARPETA_DRIVE_FIRMAS);
  var hojaFirmados = obtenerOCrearHoja(SHEET_FIRMADOS, COLUMNAS_FIRMADOS);
  var enlaces = [];
  var blobsParaCorreo = [];

  documentos.forEach(function (d) {
    var partes = d.archivoBase64.split(',');
    var mime = (partes[0].match(/data:(.*);base64/) || [])[1] || 'application/pdf';
    var bytes = Utilities.base64Decode(partes[1] || partes[0]);
    var nombreArchivo = d.archivoNombre || ('DerechoPeticion_Firmado_' + datos.cedula + '.pdf');
    var archivo = carpeta.createFile(Utilities.newBlob(bytes, mime, nombreArchivo));
    archivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    enlaces.push(archivo.getUrl());
    blobsParaCorreo.push(archivo.getBlob());

    hojaFirmados.appendRow([
      new Date().toLocaleString('es-CO'), nombres || '', apellidos || '',
      datos.cedula || '', emailDestino || '', whatsapp || '',
      d.ciudad || '', archivo.getUrl(), 'Por radicar',
    ]);
  });

  escribirFila(hoja, fila, { 'Firmado': 'TRUE', 'Enlace PDF Firmado': enlaces.join(' | ') });

  if (emailDestino) {
    try {
      var varios = documentos.length > 1;
      var asunto = varios
        ? '📄 Tus ' + documentos.length + ' Derechos de Petición están listos — JurídicosWeb'
        : '📄 Tu Derecho de Petición está listo — JurídicosWeb';
      var cuerpo = 'Hola ' + (nombres || '') + ',\n\n¡Gracias por confiar en JurídicosWeb! Adjunto' + (varios ? 's' : '') +
        ' encontrarás tu' + (varios ? 's' : '') + ' Derecho' + (varios ? 's' : '') + ' de Petición ya firmado' + (varios ? 's' : '') +
        (varios ? ', uno por cada secretaría de tránsito donde tienes multas' : '') + ', listo' + (varios ? 's' : '') + ' para radicar.\n\n' +
        'Cualquier duda, escríbenos por WhatsApp al +' + WHATSAPP_DESPACHO + '.\n\n' +
        'JurídicosWeb.com — Bufete Experto en Derecho de Tránsito';
      GmailApp.sendEmail(emailDestino, asunto, cuerpo, { attachments: blobsParaCorreo, name: 'JurídicosWeb', replyTo: EMAIL_DESPACHO });
    } catch (e) { /* no rompe el guardado si falla el envío */ }
  }

  return respuestaJson({ ok: true, enlaces: enlaces });
}

// Limpia el estado de firma del caso para permitir que el cliente firme
// de nuevo (cuando se corrigen datos o el enlace firmado era una captura).
// NO borra el PDF de Drive — solo limpia Firmado y Enlace PDF Firmado en el Sheet.
function resetarFirma(datos) {
  if (!datos.cedula) return respuestaJson({ ok: false, error: 'Falta la cédula' });
  return actualizarPorCedula(datos, { 'Firmado': 'FALSE', 'Enlace PDF Firmado': '' });
}

// Botón "Reenviar documento firmado" en el panel — usa los PDF que ya están
// guardados en Drive, no pide que el cliente vuelva a firmar. Reenvía TODOS
// los que tenga (uno por secretaría si el caso tuvo multas en varias
// ciudades), no solo el primero.
function reenviarFirmado(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso de este cliente' });

  var cedula = obtenerValorFila(hoja, fila, 'Cédula');
  var hojaFirmados = obtenerOCrearHoja(SHEET_FIRMADOS, COLUMNAS_FIRMADOS);
  var valores = hojaFirmados.getDataRange().getValues();
  var idx = {};
  COLUMNAS_FIRMADOS.forEach(function (c, i) { idx[c] = i; });

  var blobs = [];
  for (var i = 1; i < valores.length; i++) {
    if (String(valores[i][idx['Cédula']]) === String(cedula)) {
      var idArchivo = extraerIdDrive(valores[i][idx['Enlace del archivo en Drive']]);
      if (idArchivo) { try { blobs.push(DriveApp.getFileById(idArchivo).getBlob()); } catch (e) {} }
    }
  }
  if (!blobs.length) return respuestaJson({ ok: false, error: 'Este caso todavía no tiene un documento firmado guardado' });

  var emailDestino = datos.email || obtenerValorFila(hoja, fila, 'Email');
  if (!emailDestino) return respuestaJson({ ok: false, error: 'El caso no tiene correo registrado' });

  try {
    var nombres = obtenerValorFila(hoja, fila, 'Nombres');
    var varios = blobs.length > 1;
    _enviarEmail({
      to: emailDestino,
      subject: varios ? '📄 Tus Derechos de Petición firmados — JurídicosWeb' : '📄 Tu Derecho de Petición firmado — JurídicosWeb',
      body: 'Hola ' + nombres + ',\n\nTe reenviamos tu' + (varios ? 's' : '') + ' Derecho' + (varios ? 's' : '') + ' de Petición ya firmado' + (varios ? 's' : '') + ', listo' + (varios ? 's' : '') + ' para radicar.\n\n' +
        'Cualquier duda, escríbenos por WhatsApp al +' + WHATSAPP_DESPACHO + '.\n\nJurídicosWeb.com',
      attachments: blobs,
    });
    return respuestaJson({ ok: true });
  } catch (err) {
    return respuestaJson({ ok: false, error: String(err) });
  }
}

// ───────────────────────── radicación automática por correo ─────────────
//
// Radica el Derecho de Petición directamente ante la secretaría por correo
// electrónico, con respaldo jurídico explícito para que la entidad no pueda
// alegar que "solo reciben por el formulario web" — el correo es un canal
// válido conforme a la ley, y muchas plataformas de las secretarías fallan o
// entorpecen el trámite sin justificación legal.
//
// IMPORTANTE: revisa con tu abogado el texto de construirCorreoRadicacionLegal()
// antes de usarlo a gran escala — cita normas vigentes y de uso común en este
// tipo de trámite, pero como cualquier plantilla legal conviene que la
// valide tu equipo jurídico antes de radicar casos reales con ella.
// Radica CADA Derecho de Petición firmado ante SU secretaría correspondiente
// — si el cliente tiene multas en varias ciudades, cada una recibe
// únicamente su propio documento, nunca el de las otras mezclado. Busca en
// "Documentos Firmados" todas las filas de este cliente que sigan "Por
// radicar" (una por secretaría, ver marcarFirmado) y las procesa una a una.
function radicarPorCorreo(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso de este cliente' });

  var nombres = obtenerValorFila(hoja, fila, 'Nombres');
  var apellidos = obtenerValorFila(hoja, fila, 'Apellidos');
  var cedula = obtenerValorFila(hoja, fila, 'Cédula');
  var placa = obtenerValorFila(hoja, fila, 'Placa');
  var emailCliente = obtenerValorFila(hoja, fila, 'Email');
  var ciudadCaso = obtenerValorFila(hoja, fila, 'Ciudad');

  var hojaFirmados = obtenerOCrearHoja(SHEET_FIRMADOS, COLUMNAS_FIRMADOS);
  var valores = hojaFirmados.getDataRange().getValues();
  var idx = {};
  COLUMNAS_FIRMADOS.forEach(function (c, i) { idx[c] = i; });

  var pendientes = [];
  for (var i = 1; i < valores.length; i++) {
    if (String(valores[i][idx['Cédula']]) === String(cedula) && valores[i][idx['Canal de radicación']] === 'Por radicar') {
      pendientes.push({
        filaNum: i + 1,
        ciudad: valores[i][idx['Secretarías']] || ciudadCaso,
        enlace: valores[i][idx['Enlace del archivo en Drive']],
      });
    }
  }
  if (!pendientes.length) {
    return respuestaJson({ ok: false, error: 'Este caso no tiene documentos firmados pendientes de radicar. Envía primero el enlace de firma.' });
  }

  var radicados = [];
  var sinCorreo = [];
  pendientes.forEach(function (p) {
    var correoSecretaria = buscarCorreoRadicacion(p.ciudad);
    if (!correoSecretaria) { sinCorreo.push(p.ciudad); return; }

    var idArchivo = extraerIdDrive(p.enlace);
    var blob = idArchivo ? DriveApp.getFileById(idArchivo).getBlob() : null;
    var asunto = 'DERECHO DE PETICIÓN — Radicación electrónica — ' + nombres + ' ' + apellidos + ' — C.C. ' + cedula;
    var cuerpoHtml = construirCorreoRadicacionLegal(nombres, apellidos, cedula, placa, emailCliente, p.ciudad);

    // "name" cambia el nombre de remitente que ve la secretaría (aunque la
    // cuenta de correo real siga siendo la del despacho) -- así el correo se
    // percibe como enviado por el propio ciudadano, no por una firma de
    // abogados, lo que hace más viable la radicación.
    _enviarEmail({
      to: correoSecretaria, cc: EMAIL_DESPACHO, subject: asunto,
      htmlBody: cuerpoHtml, attachments: blob ? [blob] : [],
      name: nombres + ' ' + apellidos,
    });

    hojaFirmados.getRange(p.filaNum, idx['Canal de radicación'] + 1)
      .setValue('Radicado por correo a ' + correoSecretaria + ' el ' + new Date().toLocaleString('es-CO'));
    radicados.push({ ciudad: p.ciudad, correo: correoSecretaria });
  });

  if (!radicados.length) {
    var notaFalloTotal = obtenerValorFila(hoja, fila, 'Notas') || '';
    escribirFila(hoja, fila, {
      'Notas': notaFalloTotal + (notaFalloTotal ? ' | ' : '') + '⚠️ Radicación automática falló — sin correo cargado para: ' + sinCorreo.join(', ') + ' (' + new Date().toLocaleString('es-CO') + ')',
    });
    return respuestaJson({ ok: false, error: 'No encontramos el correo oficial de radicación para: ' + sinCorreo.join(', ') + '. Agrégalo en tu hoja de correos y vuelve a intentar.' });
  }

  if (emailCliente) {
    try {
      var listaTxt = radicados.map(function (r) { return r.ciudad + ' (' + r.correo + ')'; }).join(', ');
      _enviarEmail({
        to: emailCliente,
        subject: '📨 Tu Derecho de Petición ya fue radicado',
        body: 'Hola ' + nombres + ',\n\n' +
          (radicados.length > 1
            ? 'Tus Derechos de Petición quedaron radicados hoy, por correo electrónico, ante: ' + listaTxt + '.\n\n'
            : 'Tu Derecho de Petición quedó radicado hoy, por correo electrónico, ante: ' + radicados[0].correo + '.\n\n') +
          'Desde hoy corre el plazo legal de 15 días hábiles (Art. 14 de la Ley 1437 de 2011 — CPACA) para que te respondan. ' +
          'Apenas se cumpla ese plazo te avisamos automáticamente para revisar juntos la respuesta.\n\n' +
          'JurídicosWeb.com — Bufete Experto en Derecho de Tránsito',
      });
    } catch (e) { /* no rompe la radicación si falla el aviso al cliente */ }
  }

  marcarEnviado({ cedula: cedula, email: emailCliente }); // arranca el plazo de 15 días hábiles
  var notaActual = obtenerValorFila(hoja, fila, 'Notas') || '';
  var notaNueva = 'Radicado por correo (' + radicados.map(function (r) { return r.ciudad + ' → ' + r.correo; }).join('; ') + ') el ' + new Date().toLocaleString('es-CO');
  if (sinCorreo.length) {
    notaNueva += ' | ⚠️ Pendiente por radicar (sin correo cargado): ' + sinCorreo.join(', ');
  }
  escribirFila(hoja, fila, { 'Notas': notaActual + (notaActual ? ' | ' : '') + notaNueva });

  return respuestaJson({ ok: true, radicados: radicados, sinCorreo: sinCorreo });
}

// Busca en TU hoja externa de correos (CORREOS_RADICACION_SHEET_ID) el
// correo oficial de radicación para una ciudad — por nombre de columna, así
// que no importa el orden ni el nombre exacto de tus columnas, siempre que
// una contenga "ciudad"/"municipio"/"organismo" y otra "correo"/"email".
// Quita acentos/mayúsculas (normalizarTexto) y además sufijos y símbolos que
// suelen variar entre cómo se escribe una ciudad en el reporte de la multa y
// cómo quedó escrita en tu hoja de correos ("Bogotá" vs "Bogotá D.C." vs
// "BOGOTA D.C. (CUNDINAMARCA)") — así una diferencia de redacción no hace
// que la radicación automática falle silenciosamente.
function normalizarCiudadRadicacion(s) {
  var t = normalizarTexto(s);
  t = t.replace(/\(.*?\)/g, ' ');
  t = t.replace(/\bd\.?\s*c\.?\b/g, ' ');
  t = t.replace(/[^a-z0-9\s]/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t;
}

function buscarCorreoRadicacion(ciudad) {
  if (!ciudad) return null;
  try {
    var libro = SpreadsheetApp.openById(CORREOS_RADICACION_SHEET_ID);
    var hoja = libro.getSheets()[0];
    var valores = hoja.getDataRange().getValues();
    if (!valores.length) return null;
    var encabezados = valores[0].map(function (h) { return normalizarTexto(String(h)); });
    var colCiudad = -1, colCorreo = -1;
    encabezados.forEach(function (h, i) {
      if (colCiudad === -1 && /ciudad|municipio|organismo/.test(h)) colCiudad = i;
      if (colCorreo === -1 && /correo|email|mail/.test(h)) colCorreo = i;
    });
    if (colCiudad === -1 || colCorreo === -1) return null;

    var buscado = normalizarCiudadRadicacion(ciudad);
    if (!buscado) return null;
    var mejorParcial = null;
    for (var i = 1; i < valores.length; i++) {
      var actual = normalizarCiudadRadicacion(String(valores[i][colCiudad]));
      if (!actual) continue;
      var correoFila = String(valores[i][colCorreo] || '').trim();
      if (!correoFila) continue;
      if (actual === buscado) return correoFila; // coincidencia exacta: se usa de una vez
      if (!mejorParcial && (actual.indexOf(buscado) !== -1 || buscado.indexOf(actual) !== -1)) {
        mejorParcial = correoFila; // coincidencia parcial: se guarda por si no aparece una exacta
      }
    }
    return mejorParcial;
  } catch (err) {
    return null;
  }
}

// Permite agregar el correo de una secretaría directamente desde el panel
// admin, sin tener que abrir la hoja externa de correos — se usa justo
// cuando radicarPorCorreo falla por falta de correo para esa ciudad, para
// poder corregirlo y reintentar sin salir de la app.
function agregarCorreoRadicacion(datos) {
  if (!datos.ciudad || !datos.correo) return respuestaJson({ ok: false, error: 'Falta la ciudad o el correo' });
  try {
    var libro = SpreadsheetApp.openById(CORREOS_RADICACION_SHEET_ID);
    var hoja = libro.getSheets()[0];
    var valores = hoja.getDataRange().getValues();
    var colCiudad = 0, colCorreo = 1;
    if (valores.length) {
      var encabezados = valores[0].map(function (h) { return normalizarTexto(String(h)); });
      var ci = -1, co = -1;
      encabezados.forEach(function (h, i) {
        if (ci === -1 && /ciudad|municipio|organismo/.test(h)) ci = i;
        if (co === -1 && /correo|email|mail/.test(h)) co = i;
      });
      if (ci !== -1) colCiudad = ci;
      if (co !== -1) colCorreo = co;
    } else {
      hoja.appendRow(['Ciudad', 'Correo']);
    }
    var fila = [];
    fila[colCiudad] = datos.ciudad;
    fila[colCorreo] = datos.correo;
    hoja.appendRow(fila);
    return respuestaJson({ ok: true });
  } catch (err) {
    return respuestaJson({ ok: false, error: String(err) });
  }
}

function normalizarTexto(s) {
  return (s || '').toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
}

function extraerIdDrive(url) {
  var m = (url || '').match(/[-\w]{25,}/);
  return m ? m[0] : null;
}

// Carta de radicación con respaldo jurídico: exige que el correo sea
// aceptado como canal válido de radicación aunque la entidad tenga un
// formulario web propio (que en la práctica muchas veces falla o entorpece
// el trámite). Cita normas generales y de uso reconocido en Colombia sobre
// derecho de petición y validez de mensajes de datos — no inventa
// jurisprudencia puntual, precisamente para que el texto sea defendible.
function construirCorreoRadicacionLegal(nombres, apellidos, cedula, placa, emailCliente, ciudad) {
  // Utilities.formatDate con 'MMMM' usa el locale del proyecto de Apps
  // Script, que por defecto suele quedar en inglés (salía "4 de August de
  // 2026") -- se arma el mes a mano para que siempre quede en español sin
  // depender de esa configuración.
  var MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var ahora = new Date();
  var hoy = Utilities.formatDate(ahora, 'GMT-5', 'd') + ' de ' +
    MESES_ES[Number(Utilities.formatDate(ahora, 'GMT-5', 'M')) - 1] + ' de ' +
    Utilities.formatDate(ahora, 'GMT-5', 'yyyy');
  var ciudadTxt = ciudad || '';
  return '' +
    '<div style="font-family:Georgia,serif;color:#1a1a1a;line-height:1.6;max-width:700px;">' +
    '<p>' + (ciudadTxt || 'Colombia') + ', ' + hoy + '</p>' +
    '<p><strong>Señores<br>SECRETARÍA DE TRÁNSITO Y MOVILIDAD' + (ciudadTxt ? ' DE ' + ciudadTxt.toUpperCase() : '') + '</strong><br>E. S. D.</p>' +
    '<p><strong>REFERENCIA:</strong> Radicación de Derecho de Petición por correo electrónico — ' +
    'Peticionario: ' + nombres + ' ' + apellidos + ', C.C. No. ' + cedula + (placa ? ', placa ' + placa : '') + '</p>' +
    '<p>Respetados señores:</p>' +
    '<p>Adjunto a este correo remito el <strong>Derecho de Petición</strong> del ciudadano arriba referenciado, ' +
    'firmado y listo para radicar, solicitando de manera respetuosa pero firme que sea <strong>recibido, registrado y tramitado por este medio</strong>, ' +
    'por las siguientes razones de derecho:</p>' +
    '<ol>' +
    '<li>El artículo 23 de la Constitución Política consagra el derecho fundamental de petición sin sujetarlo a un canal exclusivo de presentación.</li>' +
    '<li>El artículo 5, numeral 1, de la Ley 1437 de 2011 (CPACA), modificado por la Ley 1755 de 2015, reconoce expresamente el derecho de toda persona a presentar peticiones respetuosas <strong>por cualquier medio idóneo</strong> ante las autoridades, sin que estas puedan supeditar su recepción a un canal, plataforma o formulario específico como condición de validez.</li>' +
    '<li>El artículo 3 del CPACA obliga a las autoridades a actuar conforme a los principios de <strong>eficacia, economía y celeridad</strong>, los cuales se ven vulnerados cuando se exige al ciudadano un trámite adicional no previsto en la ley, o cuando la plataforma dispuesta por la entidad presenta fallas técnicas que impiden la radicación.</li>' +
    '<li>El artículo 5 de la Ley 527 de 1999 dispone que <strong>no se negarán efectos jurídicos, validez ni fuerza obligatoria</strong> a una comunicación por la sola razón de constar en forma de mensaje de datos — un correo electrónico dirigido a la dirección oficial publicada por esa entidad en sus propios canales tiene, en consecuencia, plena validez como medio de radicación.</li>' +
    '<li>El Decreto Ley 019 de 2012 (Estatuto Antitrámites) prohíbe a las entidades públicas exigir requisitos, documentos o trámites adicionales a los estrictamente previstos en la ley para el ejercicio de un derecho.</li>' +
    '</ol>' +
    '<p>En consecuencia, se solicita comedidamente:</p>' +
    '<ol>' +
    '<li><strong>Confirmar la recepción</strong> de este correo y del Derecho de Petición adjunto, indicando el número de radicado asignado.</li>' +
    '<li><strong>Dar trámite de fondo</strong> a la petición dentro del término legal de quince (15) días hábiles previsto en el artículo 14 del CPACA, contados a partir de la fecha de este correo.</li>' +
    '<li>Notificar la respuesta a la dirección de correo electrónico ' + (emailCliente ? '<strong>' + emailCliente + '</strong>' : 'registrada en el documento adjunto') + ', que el peticionario señala expresamente para recibir notificaciones.</li>' +
    '</ol>' +
    '<p>De no recibirse respuesta de fondo dentro del término legal, o de considerarse improcedente el rechazo de esta radicación por el solo hecho de no haberse efectuado a través de un formulario o plataforma interna, el peticionario se reserva el derecho de acudir a los mecanismos judiciales y constitucionales pertinentes, incluida la acción de tutela por vulneración del derecho fundamental de petición.</p>' +
    '<p>Cordialmente,</p>' +
    '<p><strong>' + nombres + ' ' + apellidos + '</strong><br>' +
    'C.C. No. ' + cedula + (placa ? ', placa ' + placa : '') + '<br>' +
    (emailCliente || '') + '</p>' +
    '</div>';
}

// ───────────────────────── recordatorio automático (Activador diario) ─────

// Revisa todos los casos radicados sin respuesta: al llegar la fecha límite
// le recuerda por correo al CLIENTE que revise si ya llegó la respuesta, y un
// día después de vencido el plazo sin respuesta registrada, marca la tutela
// como requerida automáticamente (igual que si respondieran negativo).
function revisarRecordatorios15Dias() {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var valores = hoja.getDataRange().getValues();
  var idx = {};
  COLUMNAS_CASOS.forEach(function (c, i) { idx[c] = i; });
  var hoy = new Date(); hoy.setHours(0, 0, 0, 0);

  for (var i = 1; i < valores.length; i++) {
    var fila = valores[i];
    var docEnviado = fila[idx['Doc Enviado']] === 'TRUE' || fila[idx['Doc Enviado']] === true;
    var cerrado = fila[idx['Cerrado']] === 'TRUE' || fila[idx['Cerrado']] === true;
    var respuesta = fila[idx['Respuesta Secretaría']];
    var limiteRaw = fila[idx['Fecha Límite 15d']];
    if (!docEnviado || cerrado || respuesta || !limiteRaw) continue;

    var limite = new Date(limiteRaw); limite.setHours(0, 0, 0, 0);
    var recordatorioEnviado = fila[idx['Recordatorio Enviado']] === 'TRUE' || fila[idx['Recordatorio Enviado']] === true;
    var email = fila[idx['Email']];
    var nombres = fila[idx['Nombres']];

    if (!recordatorioEnviado && hoy.getTime() >= limite.getTime() && email) {
      enviarRecordatorioCliente(email, nombres, fila[idx['Cédula']]);
      hoja.getRange(i + 1, idx['Recordatorio Enviado'] + 1).setValue('TRUE');
    }

    var unDiaDespues = new Date(limite); unDiaDespues.setDate(unDiaDespues.getDate() + 1);
    if (hoy.getTime() >= unDiaDespues.getTime()) {
      hoja.getRange(i + 1, idx['Respuesta Secretaría'] + 1).setValue('Sin respuesta (automático)');
      hoja.getRange(i + 1, idx['Fecha Respuesta'] + 1).setValue(Utilities.formatDate(hoy, 'GMT-5', 'yyyy-MM-dd'));
      hoja.getRange(i + 1, idx['Tutela Requerida'] + 1).setValue('TRUE');
    }
  }
  aplicarFormatoCondicional(hoja);
}

// Marca que el link de firma fue enviado al cliente por WhatsApp.
function marcarLinkFirmaEnviado(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso' });
  var hoy = Utilities.formatDate(new Date(), 'GMT-5', 'yyyy-MM-dd HH:mm');
  escribirFila(hoja, fila, { 'Link Firma Enviado': 'TRUE', 'Fecha Link Firma': hoy });
  return respuestaJson({ ok: true });
}

// Botón "Enviar recordatorio" en el panel — mismo correo que el envío
// automático, pero disparado a mano por el admin (ej. para reenviarlo).
function enviarRecordatorioManual(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso' });
  var email = obtenerValorFila(hoja, fila, 'Email');
  var nombres = obtenerValorFila(hoja, fila, 'Nombres');
  var cedula = obtenerValorFila(hoja, fila, 'Cédula');
  if (!email) return respuestaJson({ ok: false, error: 'El caso no tiene correo registrado' });
  enviarRecordatorioCliente(email, nombres, cedula);
  escribirFila(hoja, fila, { 'Recordatorio Enviado': 'TRUE' });
  return respuestaJson({ ok: true });
}

// Correo de los 15 días — explica la tutela (garantía: solo se paga si
// resulta positiva) y trae un botón directo a WhatsApp para que el cliente
// confirme que quiere iniciarla, sin tener que escribir nada él mismo.
function enviarRecordatorioCliente(email, nombres, cedula) {
  var asunto = '⏰ Ya se cumplieron los 15 días hábiles — revisa tu respuesta';
  var msgWa = encodeURIComponent('Hola, soy ' + (nombres || '') + ' (C.C. ' + (cedula || '') + '). Ya pasaron los 15 días hábiles y no he recibido respuesta de la Secretaría de Tránsito. Quiero iniciar la Tutela (pago los $45.000 solo si resulta positiva).');
  var linkWa = 'https://wa.me/' + WHATSAPP_DESPACHO + '?text=' + msgWa;
  var cuerpoHtml = '' +
    '<div style="font-family:Arial,sans-serif;color:#1e293b;max-width:560px;">' +
    '<div style="background:#2e1065;padding:16px 20px;border-radius:10px 10px 0 0;"><p style="color:#2dd4bf;font-weight:800;font-size:15px;margin:0;">JurídicosWeb.com</p></div>' +
    '<div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 10px 10px;padding:20px;">' +
    '<p>Hola ' + (nombres || '') + ',</p>' +
    '<p>Ya se cumplió el plazo legal de <strong>15 días hábiles</strong> (Art. 14 de la Ley 1437 de 2011 — CPACA) desde que radicamos tu Derecho de Petición.</p>' +
    '<p>Por favor revisa tu correo (incluida la carpeta de spam) y el SIMIT para confirmar si la secretaría ya respondió.</p>' +
    '<div style="background:#f8fafc;border-radius:10px;padding:16px;margin:18px 0;">' +
    '<p style="margin:0 0 8px;font-weight:700;color:#2e1065;">¿No te han respondido, o la respuesta fue negativa?</p>' +
    '<p style="margin:0 0 14px;font-size:14px;">Podemos iniciar de inmediato una <strong>Acción de Tutela</strong> para exigir la respuesta y proteger tu derecho. Tiene un costo de <strong>$45.000</strong> — y solo lo pagas <strong>si el resultado es positivo</strong>. Esa es nuestra garantía.</p>' +
    '<a href="' + linkWa + '" style="display:inline-block;background:#25D366;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:700;font-size:14px;">💬 Quiero iniciar mi Tutela</a>' +
    '</div>' +
    '<p style="font-size:13px;color:#64748b;">Si ya te respondieron a favor, ignora este mensaje — nuestro equipo ya está al tanto y seguirá con el proceso de eliminación.</p>' +
    '<p>JurídicosWeb.com — Bufete Experto en Derecho de Tránsito</p>' +
    '</div></div>';
  try { _enviarEmail({ to: email, subject: asunto, htmlBody: cuerpoHtml }); } catch (e) { /* cuota de correo agotada u otro error — no rompe el resto del chequeo */ }
}

// ───────────────────────── campaña de remarketing por correo ─────────────
//
// Le escribe automáticamente a todo lead que llenó sus datos pero no ha
// pagado (nunca a quien ya pagó o ya cerró su caso). Cada envío avanza al
// cliente una "etapa" — el mensaje se vuelve progresivamente más directo
// (valor → costo real de esperar → prueba social → atención limitada →
// último aviso), y después de la etapa final el sistema deja de escribirle
// solo, sin necesidad de revisarlo a mano.
//
// Se dispara de dos formas:
//   1. Botón "Enviar campaña ahora" en el panel admin (acción
//      'enviar_remarketing_ahora').
//   2. Automático, dos veces al día, una vez que corras UNA SOLA VEZ la
//      función instalarTriggersRemarketing() (ver más abajo).

var REMARKETING_LIMITE_POR_CORRIDA = 60; // deja margen bajo la cuota diaria de Gmail para el resto de correos del sistema
var REMARKETING_HORAS_MIN_ENTRE_ENVIOS = 4; // evita un envío duplicado si el botón manual coincide con el disparador automático
var REMARKETING_TOTAL_ENVIOS = 10; // 5 etapas de 2 envíos cada una — después de esto, se detiene solo

function enviarRemarketingMasivo() {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var valores = hoja.getDataRange().getValues();
  var idx = {};
  COLUMNAS_CASOS.forEach(function (c, i) { idx[c] = i; });
  var ahora = new Date();
  var enviados = 0, elegibles = 0;

  for (var i = 1; i < valores.length && enviados < REMARKETING_LIMITE_POR_CORRIDA; i++) {
    var fila = valores[i];
    var email = fila[idx['Email']];
    var pagoOk = fila[idx['Pago OK']] === true || fila[idx['Pago OK']] === 'TRUE';
    var cerrado = fila[idx['Cerrado']] === true || fila[idx['Cerrado']] === 'TRUE';
    var activoRaw = fila[idx['Remarketing Activo']];
    var inactivo = activoRaw === false || activoRaw === 'FALSE';
    if (!email || pagoOk || cerrado || inactivo) continue;

    var envios = Number(fila[idx['Remarketing Envíos']]) || 0;
    if (envios >= REMARKETING_TOTAL_ENVIOS) continue;

    var ultimaFecha = fila[idx['Remarketing Última Fecha']];
    if (ultimaFecha) {
      var horasDesde = (ahora.getTime() - new Date(ultimaFecha).getTime()) / 3600000;
      if (horasDesde < REMARKETING_HORAS_MIN_ENTRE_ENVIOS) continue;
    }

    elegibles++;
    var etapa = Math.floor(envios / 2) + 1; // envíos 0-1→etapa 1 · 2-3→2 · 4-5→3 · 6-7→4 · 8-9→5
    var datosCliente = {
      nombres: fila[idx['Nombres']], cedula: fila[idx['Cédula']],
      plan: fila[idx['Plan']], monto: fila[idx['Monto Total']],
    };
    var correo = construirCorreoRemarketingEtapa(etapa, datosCliente);

    try {
      _enviarEmail({
        to: email, subject: correo.asunto, htmlBody: correo.cuerpo,
        name: 'JurídicosWeb — Equipo Legal', replyTo: EMAIL_DESPACHO,
      });
      var nuevosEnvios = envios + 1;
      hoja.getRange(i + 1, idx['Remarketing Envíos'] + 1).setValue(nuevosEnvios);
      hoja.getRange(i + 1, idx['Remarketing Última Fecha'] + 1).setValue(ahora);
      if (nuevosEnvios >= REMARKETING_TOTAL_ENVIOS) {
        hoja.getRange(i + 1, idx['Remarketing Activo'] + 1).setValue('FALSE');
      }
      enviados++;
    } catch (e) { /* cuota agotada u otro error puntual — sigue con el resto de la lista */ }
  }

  aplicarFormatoCondicional(hoja);
  return respuestaJson({ ok: true, enviados: enviados, elegibles: elegibles });
}

// Etiqueta legible del plan para usar dentro del texto del correo.
function etiquetaPlanRemarketing(plan) {
  if (/Adelanto/i.test(plan || '')) return 'tu Plan Pago al Eliminar';
  if (/Eliminar todas/i.test(plan || '')) return 'el trámite que elimina todas tus multas';
  return 'tu Derecho de Petición';
}

// Construye asunto + cuerpo según la etapa (1 a 5). Cada etapa aplica un
// principio de venta distinto, en orden creciente de firmeza — sin
// inventar descuentos, cupos o plazos falsos: toda la urgencia que se usa
// aquí es real (el plazo legal, el riesgo de intereses, la atención del
// equipo), que es justamente lo que la hace efectiva sin ser engañosa.
function construirCorreoRemarketingEtapa(etapa, datos) {
  var nombre = (datos.nombres || '').split(' ')[0] || 'cliente';
  var cedula = datos.cedula || '';
  var planTxt = etiquetaPlanRemarketing(datos.plan);
  var asunto, titulo, parrafos;

  if (etapa === 1) {
    asunto = 'Tu documento legal ya está redactado — falta un paso';
    titulo = 'Tu Derecho de Petición ya está listo para firmar';
    parrafos = [
      'Hola ' + nombre + ', revisamos tu caso y encontramos fundamento legal real para solicitar la eliminación de tu multa.',
      'El documento de ' + planTxt + ' ya está redactado a tu nombre. Solo falta que entres, lo revises, lo firmes y actives tu caso para que empecemos a radicarlo.',
      'Es un proceso corto: toma menos de dos minutos desde tu teléfono, y puedes verlo antes de decidir nada más.',
    ];
  } else if (etapa === 2) {
    asunto = 'Mientras tu caso siga sin activar, la multa sigue vigente';
    titulo = 'Cada día que pasa cuenta en tu caso';
    parrafos = [
      'Hola ' + nombre + ', tu caso sigue abierto, pero mientras no actives tu Derecho de Petición, la multa continúa vigente en el sistema — puede seguir generando intereses o, en algunos casos, pasar a cobro coactivo.',
      'Tu documento ya fue preparado con el fundamento legal correspondiente a tu situación. Actívalo cuando quieras — entre más pronto lo hagas, más pronto empieza a correr el plazo legal para que te respondan.',
    ];
  } else if (etapa === 3) {
    asunto = 'Así se ha resuelto el mismo tipo de caso que el tuyo';
    titulo = 'Tu caso tiene el mismo fundamento legal que casos ya resueltos';
    parrafos = [
      'Hola ' + nombre + ', hemos tramitado casos con el mismo fundamento legal que el tuyo, y la respuesta de las secretarías de tránsito suele ser favorable cuando el Derecho de Petición está bien sustentado — como el tuyo.',
      'Tu documento sigue disponible para firmar, sin ningún costo hasta que decidas activarlo. Solo pagas si tu caso realmente aplica, y ya confirmamos que el tuyo aplica.',
    ];
  } else if (etapa === 4) {
    asunto = 'Estamos por priorizar los casos que sí avanzan';
    titulo = 'Tu caso sigue en espera de tu confirmación';
    parrafos = [
      'Hola ' + nombre + ', nuestro equipo dedica seguimiento personalizado a cada caso que se activa formalmente. Los casos que quedan varios días sin confirmar pasan a un segundo plano frente a los que sí avanzan.',
      'Tu documento sigue disponible, con el mismo fundamento legal identificado desde el principio. Si todavía te interesa resolver tu multa, este es un buen momento para activarlo.',
    ];
  } else {
    asunto = 'Último aviso automático sobre tu caso';
    titulo = 'Este es el último recordatorio automático que te enviamos';
    parrafos = [
      'Hola ' + nombre + ', te hemos escrito varias veces sobre tu Derecho de Petición, que sigue listo para firmar y activar.',
      'Este es el último recordatorio automático — tu documento permanece disponible, pero de aquí en adelante no volverás a recibir estos correos salvo que actives tu caso o nos escribas directamente.',
      'Si cambiaste de opinión o tienes alguna duda, responde este correo y te ayudamos personalmente — sin ningún compromiso.',
    ];
  }

  return { asunto: asunto, cuerpo: plantillaCorreoRemarketing(nombre, titulo, parrafos, cedula) };
}

// Plantilla visual compartida por las 5 etapas — un solo diseño profesional
// (sin emoji, tipografía serif para el cuerpo institucional) para que la
// campaña se sienta como una sola comunicación coherente, no cinco correos
// distintos. El enlace lleva directo al documento de ESE cliente (mismo
// módulo que usa el enlace de firma remota), sin pasos de más.
function plantillaCorreoRemarketing(nombre, tituloPrincipal, parrafos, cedula) {
  var linkFirma = FIRMAR_BASE_URL + '?cedula=' + encodeURIComponent(cedula);
  var parrafosHtml = parrafos.map(function (p) {
    return '<p style="margin:0 0 14px;font-size:14px;line-height:1.7;color:#334155;">' + p + '</p>';
  }).join('');
  return '' +
    '<div style="font-family:Georgia,\'Times New Roman\',serif;background:#f4f1fa;padding:28px 16px;">' +
    '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 18px rgba(46,16,101,0.08);">' +
    '<div style="background:#2e1065;padding:22px 28px;">' +
    '<p style="color:#ffffff;font-size:16px;font-weight:700;letter-spacing:.4px;margin:0;font-family:Georgia,serif;">JurídicosWeb</p>' +
    '<p style="color:#a78bda;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;margin:4px 0 0;font-family:Arial,sans-serif;">Derecho de Tránsito</p>' +
    '</div>' +
    '<div style="padding:30px 28px;">' +
    '<p style="font-size:11px;letter-spacing:1.2px;text-transform:uppercase;color:#0f8f80;font-weight:700;margin:0 0 12px;font-family:Arial,sans-serif;">Caso de ' + nombre + '</p>' +
    '<h1 style="font-family:Georgia,serif;font-size:21px;color:#1a1a2e;margin:0 0 18px;line-height:1.35;font-weight:700;">' + tituloPrincipal + '</h1>' +
    parrafosHtml +
    '<div style="text-align:center;margin:28px 0 6px;">' +
    '<a href="' + linkFirma + '" style="display:inline-block;background:#2dd4bf;color:#1a1035;text-decoration:none;padding:15px 32px;border-radius:8px;font-weight:700;font-size:14px;font-family:Arial,sans-serif;">Ver mi documento y continuar</a>' +
    '</div>' +
    '<p style="font-size:12px;color:#94a3b8;text-align:center;margin:18px 0 0;font-family:Arial,sans-serif;">O copia este enlace en tu navegador:<br>' + linkFirma + '</p>' +
    '</div>' +
    '<div style="background:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;">' +
    '<p style="font-size:11px;color:#94a3b8;margin:0;line-height:1.6;font-family:Arial,sans-serif;">Recibiste este correo porque iniciaste una consulta en JurídicosWeb.com. Si no quieres seguir recibiendo estos recordatorios, responde este correo con la palabra BAJA.</p>' +
    '</div>' +
    '</div></div>';
}

// Ejecuta esto UNA SOLA VEZ desde el editor de Apps Script (selecciona esta
// función en el menú de arriba y dale ▶ Ejecutar) para activar el envío
// automático dos veces al día — una entre las 9 y 10 a.m., otra entre las
// 4 y 5 p.m. (Apps Script no permite fijar el minuto exacto). Es seguro
// volver a ejecutarla más de una vez: primero borra cualquier disparador
// anterior de esta misma función, así nunca queda duplicado el envío.
function instalarTriggersRemarketing() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'enviarRemarketingMasivo') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('enviarRemarketingMasivo').timeBased().everyDays(1).atHour(9).create();
  ScriptApp.newTrigger('enviarRemarketingMasivo').timeBased().everyDays(1).atHour(16).create();
}

// Por si alguna vez quieres apagar el envío automático sin borrar el resto
// del script — corre esta función una sola vez desde el editor.
function desinstalarTriggersRemarketing() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'enviarRemarketingMasivo') ScriptApp.deleteTrigger(t);
  });
}

// ───────────────────────── agente de WhatsApp con IA ──────────────────────
//
// El agente (Cloudflare Worker + Claude, ver whatsapp-agent/) llama a estas
// 3 acciones para: 1) saber si quien escribe ya tiene un caso, 2) leer el
// historial de la conversación (para recordar de qué hablaron aunque el
// Worker se reinicie), y 3) guardar cada mensaje — todo queda en esta misma
// hoja, visible para ti igual que el resto del CRM.

var SHEET_CONVERSACIONES_IA = 'Conversaciones IA';
var COLUMNAS_CONVERSACIONES_IA = ['Fecha', 'Teléfono', 'Rol', 'Mensaje'];

// Compara solo los últimos 10 dígitos — así "573001234567", "3001234567" y
// "+57 300 123 4567" se reconocen como el mismo número sin importar el
// formato en que haya llegado.
function normalizarTelefono(t) {
  return String(t || '').replace(/\D/g, '').slice(-10);
}

function buscarCasoPorTelefono(datos) {
  if (!datos.telefono) return respuestaJson({ ok: false, error: 'Falta el teléfono' });
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var valores = hoja.getDataRange().getValues();
  var idx = {};
  COLUMNAS_CASOS.forEach(function (c, i) { idx[c] = i; });
  var tel = normalizarTelefono(datos.telefono);
  for (var i = valores.length - 1; i >= 1; i--) {
    if (normalizarTelefono(valores[i][idx['WhatsApp']]) === tel) {
      var fila = valores[i];
      return respuestaJson({
        ok: true, encontrado: true, caso: {
          nombres: fila[idx['Nombres']], apellidos: fila[idx['Apellidos']], cedula: fila[idx['Cédula']],
          plan: fila[idx['Plan']], montoTotal: fila[idx['Monto Total']],
          pagoOk: fila[idx['Pago OK']] === 'TRUE' || fila[idx['Pago OK']] === true,
          firmado: fila[idx['Firmado']] === 'TRUE' || fila[idx['Firmado']] === true,
          docEnviado: fila[idx['Doc Enviado']] === 'TRUE' || fila[idx['Doc Enviado']] === true,
        },
      });
    }
  }
  return respuestaJson({ ok: true, encontrado: false });
}

function guardarMensajeIA(datos) {
  if (!datos.telefono || !datos.rol || datos.mensaje === undefined) {
    return respuestaJson({ ok: false, error: 'Faltan teléfono, rol o mensaje' });
  }
  var hoja = obtenerOCrearHoja(SHEET_CONVERSACIONES_IA, COLUMNAS_CONVERSACIONES_IA);
  hoja.appendRow([new Date().toLocaleString('es-CO'), normalizarTelefono(datos.telefono), datos.rol, datos.mensaje]);
  return respuestaJson({ ok: true });
}

// Devuelve los últimos N mensajes (cliente + agente intercalados, en orden
// cronológico) de este número — así el agente recuerda la conversación
// aunque el Worker se haya reiniciado entre un mensaje y el siguiente.
function obtenerHistorialIA(datos) {
  if (!datos.telefono) return respuestaJson({ ok: false, error: 'Falta el teléfono' });
  var hoja = obtenerOCrearHoja(SHEET_CONVERSACIONES_IA, COLUMNAS_CONVERSACIONES_IA);
  var valores = hoja.getDataRange().getValues();
  var tel = normalizarTelefono(datos.telefono);
  var limite = Number(datos.limite) || 20;
  var mensajes = [];
  for (var i = valores.length - 1; i >= 1 && mensajes.length < limite; i--) {
    if (normalizarTelefono(valores[i][1]) === tel) {
      mensajes.unshift({ rol: valores[i][2], mensaje: valores[i][3], fecha: valores[i][0] });
    }
  }
  return respuestaJson({ ok: true, mensajes: mensajes });
}

// ───────────────────────── flujo de tutela ─────────────────────────
//
// El cliente confirma por WhatsApp (desde el botón del correo de arriba)
// que quiere iniciar la tutela. El admin, al ver ese mensaje, activa la
// tutela desde el panel: esto le envía al cliente el enlace para firmarla
// digitalmente desde el teléfono (mismo módulo firmar.html, en modo tutela).
function activarTutela(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso' });

  var nombres = obtenerValorFila(hoja, fila, 'Nombres');
  var email = obtenerValorFila(hoja, fila, 'Email');
  var cedula = obtenerValorFila(hoja, fila, 'Cédula');

  escribirFila(hoja, fila, { 'Tutela Requerida': 'TRUE', 'Tutela Valor': VALOR_TUTELA });

  if (email) {
    var linkFirma = FIRMAR_BASE_URL + '?cedula=' + encodeURIComponent(cedula) + '&tipo=tutela';
    var cuerpoHtml = '' +
      '<div style="font-family:Arial,sans-serif;color:#1e293b;max-width:560px;">' +
      '<div style="background:#2e1065;padding:16px 20px;border-radius:10px 10px 0 0;"><p style="color:#2dd4bf;font-weight:800;font-size:15px;margin:0;">JurídicosWeb.com</p></div>' +
      '<div style="border:1px solid #e2e8f0;border-top:none;border-radius:0 0 10px 10px;padding:20px;">' +
      '<p>Hola ' + nombres + ',</p>' +
      '<p>Ya preparamos tu <strong>Acción de Tutela</strong> para exigir la respuesta a tu Derecho de Petición. Recuerda: el costo de $45.000 <strong>solo se cobra si el resultado es positivo</strong> — no arriesgas nada.</p>' +
      '<p>Fírmala ahora mismo desde tu celular, toma 2 minutos:</p>' +
      '<a href="' + linkFirma + '" style="display:inline-block;background:#2dd4bf;color:#2e1065;text-decoration:none;padding:13px 24px;border-radius:8px;font-weight:800;font-size:14px;">🖊️ Firmar mi Tutela</a>' +
      '<p style="font-size:13px;color:#64748b;margin-top:16px;">Cualquier duda, escríbenos por WhatsApp al +' + WHATSAPP_DESPACHO + '.</p>' +
      '<p>JurídicosWeb.com — Bufete Experto en Derecho de Tránsito</p>' +
      '</div></div>';
    try {
      _enviarEmail({ to: email, subject: '⚖️ Tu Acción de Tutela está lista para firmar', htmlBody: cuerpoHtml });
    } catch (e) { /* no rompe la activación si falla el envío */ }
  }
  return respuestaJson({ ok: true });
}

// Igual que marcarFirmado() pero para la tutela — guarda el PDF firmado en
// Drive, marca el caso, y le reenvía el documento firmado al cliente.
function marcarTutelaFirmada(datos) {
  if (!datos.archivoBase64 || !datos.cedula) {
    return respuestaJson({ ok: false, error: 'Falta el archivo firmado o la cédula del caso' });
  }
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso' });

  var carpeta = obtenerOCrearCarpeta(CARPETA_DRIVE_FIRMAS);
  var partes = datos.archivoBase64.split(',');
  var mime = (partes[0].match(/data:(.*);base64/) || [])[1] || 'application/pdf';
  var bytes = Utilities.base64Decode(partes[1] || partes[0]);
  var nombreArchivo = datos.archivoNombre || ('Tutela_Firmada_' + datos.cedula + '.pdf');
  var archivo = carpeta.createFile(Utilities.newBlob(bytes, mime, nombreArchivo));
  archivo.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  escribirFila(hoja, fila, { 'Tutela Firmada': 'TRUE', 'Enlace PDF Tutela': archivo.getUrl() });

  var emailDestino = datos.email || obtenerValorFila(hoja, fila, 'Email');
  if (emailDestino) {
    try {
      _enviarEmail({
        to: emailDestino,
        subject: '⚖️ Tu Acción de Tutela firmada — JurídicosWeb',
        body: 'Hola ' + (datos.nombres || obtenerValorFila(hoja, fila, 'Nombres')) + ',\n\n' +
          'Adjunto tu Acción de Tutela ya firmada. Nuestro equipo la radicará ante el juzgado competente.\n\n' +
          'Recuerda: el costo de $45.000 solo se cobra si el resultado es positivo.\n\n' +
          'JurídicosWeb.com — Bufete Experto en Derecho de Tránsito',
        attachments: [archivo.getBlob()],
      });
    } catch (e) { /* no rompe el guardado si falla el envío */ }
  }
  return respuestaJson({ ok: true, enlaceArchivo: archivo.getUrl() });
}

// resultado: 'positiva' | 'negativa' — si es positiva, deja el cobro de los
// $45.000 pendiente (esa es la garantía: se cobra solo cuando ya ganó).
function marcarTutelaResultado(datos) {
  var valores = { 'Resultado Tutela': datos.resultado === 'positiva' ? 'Positiva' : 'Negativa' };
  if (datos.resultado === 'positiva') valores['Tutela Pagada'] = 'FALSE';
  return actualizarPorCedula(datos, valores);
}

function marcarTutelaPagada(datos) {
  return actualizarPorCedula(datos, { 'Tutela Pagada': 'TRUE', 'Cerrado': 'TRUE' });
}

// Guarda los datos de las multas (fecha, ciudad, notificación, etc.) que el
// admin carga a mano para un caso que llegó por WhatsApp — con esto ya
// guardado, el enlace de firma (firmar.html) salta directo al documento sin
// pedirle nada al cliente, porque encuentra "Multas Reportadas" con datos.
function guardarMultasEstructuradas(datos) {
  if (!datos.multasReportadas) return respuestaJson({ ok: false, error: 'Falta la lista de multas' });
  // Con la multa ya cargada el documento queda listo para enviar a firmar —
  // se marca "Autorizar" de una vez para no obligar a un clic aparte que ya
  // no aporta nada en este flujo.
  return actualizarPorCedula(datos, { 'Multas Reportadas': datos.multasReportadas, 'Autorizar': 'TRUE' });
}

// Completa nombres/cédula/placa/whatsapp/ciudad de un caso que llegó
// incompleto (típicamente un lead de WhatsApp que solo dio la placa, sin
// cédula) — busca por cédula si ya la tiene, o por correo si todavía no.
// Se usa desde el panel justo antes de confirmar un pago, para que el
// Derecho de Petición nunca salga con datos vacíos o a medias.
function completarDatosCliente(datos) {
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  // Buscar por cédula original, email original, o WA original (en ese orden)
  var wa_busq = datos.whatsappActual || datos.whatsapp || '';
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedulaActual || datos.cedula, datos.email || datos.emailNuevo, wa_busq);
  // Si no existe el caso, crearlo con guardarLead (que también busca por WA)
  // antes de intentar actualizar.
  if (fila === -1) {
    var leadData = {
      cedula:    datos.cedula   || datos.cedulaActual || '',
      email:     datos.emailNuevo || datos.email || '',
      whatsapp:  datos.whatsapp || '',
      nombres:   datos.nombres   || '',
      apellidos: datos.apellidos || '',
      placa:     datos.placa     || '',
      ciudad:    datos.ciudad    || '',
      plan:      'garantia',
      estadoPago: 'Pago Nequi Pendiente',
      notas:     'Caso creado desde admin — cliente pagó por WA/Nequi antes de registro automático.',
    };
    guardarLead(leadData);
    return respuestaJson({ ok: true, reactivado: false, creado: true });
  }

  // Estos campos quedan impresos dentro del propio Derecho de Petición
  // (encabezado, hechos, notificaciones) — si alguno cambia DESPUÉS de que
  // el cliente ya firmó, el PDF que ya existe quedó con el dato viejo o
  // erróneo (ej. una cédula mal digitada) y no sirve para radicar.
  var camposDocumento = { nombres: 'Nombres', apellidos: 'Apellidos', cedula: 'Cédula', placa: 'Placa', whatsapp: 'WhatsApp', ciudad: 'Ciudad' };
  var huboCambioRelevante = false;
  Object.keys(camposDocumento).forEach(function (campo) {
    if (datos[campo] && String(datos[campo]) !== String(obtenerValorFila(hoja, fila, camposDocumento[campo]) || '')) {
      huboCambioRelevante = true;
    }
  });
  if (datos.emailNuevo && String(datos.emailNuevo) !== String(obtenerValorFila(hoja, fila, 'Email') || '')) {
    huboCambioRelevante = true;
  }
  // Override manual del admin: el checkbox del panel para forzar la
  // regeneración aunque el dato ya se hubiera corregido en un guardado
  // anterior (antes de que existiera este reinicio automático) y por eso
  // ya no se detecte como "cambio" en esta pasada.
  if (datos.forzarReinicio) huboCambioRelevante = true;

  var valores = {};
  if (datos.nombres) valores['Nombres'] = datos.nombres;
  if (datos.apellidos) valores['Apellidos'] = datos.apellidos;
  if (datos.cedula) valores['Cédula'] = datos.cedula;
  if (datos.placa) valores['Placa'] = datos.placa;
  if (datos.whatsapp) valores['WhatsApp'] = datos.whatsapp;
  // "emailNuevo" (no "email") a propósito: "email" ya se usa para ubicar la
  // fila del cliente por su correo ORIGINAL — si se reutilizara ese mismo
  // campo para el valor corregido, la búsqueda fallaría en el mismo
  // request que intenta arreglar un correo mal digitado.
  if (datos.emailNuevo) valores['Email'] = datos.emailNuevo;
  if (datos.ciudad) valores['Ciudad'] = datos.ciudad;
  if (datos.dpto) valores['Departamento'] = datos.dpto;

  var yaFirmado = obtenerValorFila(hoja, fila, 'Firmado') === 'TRUE' || obtenerValorFila(hoja, fila, 'Firmado') === true;
  var yaRadicado = obtenerValorFila(hoja, fila, 'Doc Enviado') === 'TRUE' || obtenerValorFila(hoja, fila, 'Doc Enviado') === true;
  var reactivado = false;
  if (huboCambioRelevante && yaFirmado) {
    // Reinicia el estado de firma: esto hace que el botón "Enviar enlace de
    // firma" vuelva a aparecer en el panel (en vez de "Reenviar documento
    // firmado"), listo para generar y firmar un documento NUEVO con los
    // datos ya corregidos — no reenvía el PDF viejo, que sigue siendo el
    // que tenía el error.
    valores['Firmado'] = 'FALSE';
    valores['Enlace PDF Firmado'] = '';
    if (yaRadicado) valores['Doc Enviado'] = 'FALSE';
    var notaActual = obtenerValorFila(hoja, fila, 'Notas') || '';
    var notaNueva = '⚠️ Se corrigieron datos después de firmar' + (yaRadicado ? ' y radicar' : '') +
      ' — se reinició el estado para generar y firmar un documento nuevo con los datos correctos (' + new Date().toLocaleString('es-CO') + ').';
    valores['Notas'] = notaActual + (notaActual ? ' | ' : '') + notaNueva;
    reactivado = true;
  }

  escribirFila(hoja, fila, valores);
  aplicarFormatoCondicional(hoja);
  return respuestaJson({ ok: true, reactivado: reactivado });
}

// Suma N días HÁBILES (lunes a viernes, sin festivos colombianos) a una
// fecha — usa el calendario oficial de Colombia (ver festivosColombia()).
function sumarDiasHabiles(fechaInicio, dias) {
  var fecha = new Date(fechaInicio);
  var contados = 0;
  while (contados < dias) {
    fecha.setDate(fecha.getDate() + 1);
    var dow = fecha.getDay();
    if (dow !== 0 && dow !== 6 && !esFestivoColombia(fecha)) contados++;
  }
  return fecha;
}

// ───────────────────────── festivos de Colombia (Ley 51 de 1983 / Ley Emiliani) ─
//
// Calcula los 18 festivos oficiales de un año: 6 de fecha fija, 7 de fecha
// fija pero trasladables al lunes siguiente si no caen en lunes (Ley
// Emiliani), y 5 que dependen del Domingo de Pascua (2 fijos: Jueves y
// Viernes Santo; 3 trasladables a lunes: Ascensión, Corpus Christi y Sagrado
// Corazón de Jesús).
function domingoPascua(anio) {
  var a = anio % 19;
  var b = Math.floor(anio / 100);
  var c = anio % 100;
  var d = Math.floor(b / 4);
  var e = b % 4;
  var f = Math.floor((b + 8) / 25);
  var g = Math.floor((b - f + 1) / 3);
  var h = (19 * a + b - d - g + 15) % 30;
  var i = Math.floor(c / 4);
  var k = c % 4;
  var l = (32 + 2 * e + 2 * i - h - k) % 7;
  var m = Math.floor((a + 11 * h + 22 * l) / 451);
  var mes = Math.floor((h + l - 7 * m + 114) / 31); // 3 = marzo, 4 = abril
  var dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(anio, mes - 1, dia);
}

function sumarDiasFecha(fecha, dias) {
  var f = new Date(fecha);
  f.setDate(f.getDate() + dias);
  return f;
}

// Traslada al lunes siguiente si la fecha no cae en lunes (Ley Emiliani).
function trasladarALunes(fecha) {
  var f = new Date(fecha);
  var dow = f.getDay();
  if (dow !== 1) f.setDate(f.getDate() + ((8 - dow) % 7));
  return f;
}

var _cacheFestivos = {};
function festivosColombia(anio) {
  if (_cacheFestivos[anio]) return _cacheFestivos[anio];
  var pascua = domingoPascua(anio);
  var festivos = [
    new Date(anio, 0, 1),   // Año Nuevo
    new Date(anio, 4, 1),   // Día del Trabajo
    new Date(anio, 6, 20),  // Independencia
    new Date(anio, 7, 7),   // Batalla de Boyacá
    new Date(anio, 11, 8),  // Inmaculada Concepción
    new Date(anio, 11, 25), // Navidad
    trasladarALunes(new Date(anio, 0, 6)),   // Reyes Magos
    trasladarALunes(new Date(anio, 2, 19)),  // San José
    trasladarALunes(new Date(anio, 5, 29)),  // San Pedro y San Pablo
    trasladarALunes(new Date(anio, 7, 15)),  // Asunción de la Virgen
    trasladarALunes(new Date(anio, 9, 12)),  // Día de la Raza
    trasladarALunes(new Date(anio, 10, 1)),  // Todos los Santos
    trasladarALunes(new Date(anio, 10, 11)), // Independencia de Cartagena
    sumarDiasFecha(pascua, -3), // Jueves Santo
    sumarDiasFecha(pascua, -2), // Viernes Santo
    trasladarALunes(sumarDiasFecha(pascua, 39)), // Ascensión del Señor
    trasladarALunes(sumarDiasFecha(pascua, 60)), // Corpus Christi
    trasladarALunes(sumarDiasFecha(pascua, 68)), // Sagrado Corazón de Jesús
  ];
  var claves = festivos.map(function (f) { return Utilities.formatDate(f, 'GMT-5', 'yyyy-MM-dd'); });
  _cacheFestivos[anio] = claves;
  return claves;
}

function esFestivoColombia(fecha) {
  var claves = festivosColombia(fecha.getFullYear());
  return claves.indexOf(Utilities.formatDate(fecha, 'GMT-5', 'yyyy-MM-dd')) !== -1;
}

// ───────────────────────── utilidades de hoja ─────────────────────────

function obtenerOCrearHoja(nombre, columnas) {
  var libro = SpreadsheetApp.getActiveSpreadsheet();
  var hoja = libro.getSheetByName(nombre);
  if (!hoja) {
    hoja = libro.insertSheet(nombre);
    hoja.appendRow(columnas);
    var encabezado = hoja.getRange(1, 1, 1, columnas.length);
    encabezado.setFontWeight('bold').setBackground('#0a1628').setFontColor('#ffffff');
    hoja.setFrozenRows(1);
    hoja.autoResizeColumns(1, columnas.length);
  } else if (nombre === SHEET_CASOS) {
    asegurarColumnas(hoja, columnas);
  }
  return hoja;
}

// Si la hoja ya existía de antes (como la tuya en producción) y le agregamos
// columnas nuevas al arreglo COLUMNAS_CASOS, esto las agrega automáticamente
// al final de tu hoja real la primera vez que el script vuelve a correr —
// no necesitas tocar la hoja a mano.
function asegurarColumnas(hoja, columnas) {
  var anchoActual = hoja.getLastColumn();
  var encabezados = anchoActual > 0 ? hoja.getRange(1, 1, 1, anchoActual).getValues()[0] : [];
  var faltantes = columnas.filter(function (c) { return encabezados.indexOf(c) === -1; });
  if (!faltantes.length) return;
  var rango = hoja.getRange(1, anchoActual + 1, 1, faltantes.length);
  rango.setValues([faltantes]).setFontWeight('bold').setBackground('#0a1628').setFontColor('#ffffff');
}

function obtenerOCrearCarpeta(nombre) {
  var carpetas = DriveApp.getFoldersByName(nombre);
  return carpetas.hasNext() ? carpetas.next() : DriveApp.createFolder(nombre);
}

// Devuelve el número de fila (1-based, incluye encabezado) de la ÚLTIMA
// coincidencia por cédula (o por email si no hay cédula), o -1 si no existe.
function buscarFilaPorCedulaOEmail(hoja, cedula, email, whatsapp) {
  var valores = hoja.getDataRange().getValues();
  var colCedula = COLUMNAS_CASOS.indexOf('Cédula');
  var colEmail  = COLUMNAS_CASOS.indexOf('Email');
  var colWA     = COLUMNAS_CASOS.indexOf('WhatsApp');
  // Prioridad: cédula > email > WhatsApp (últimos 10 dígitos)
  var waNorm = whatsapp ? String(whatsapp).replace(/\D/g,'').slice(-10) : '';
  for (var i = valores.length - 1; i >= 1; i--) {
    if (cedula && valores[i][colCedula] && String(valores[i][colCedula]) === String(cedula)) return i + 1;
  }
  for (var j = valores.length - 1; j >= 1; j--) {
    if (email && valores[j][colEmail] && String(valores[j][colEmail]).toLowerCase() === String(email).toLowerCase()) return j + 1;
  }
  if (waNorm) {
    for (var k = valores.length - 1; k >= 1; k--) {
      var waFila = String(valores[k][colWA]||'').replace(/\D/g,'').slice(-10);
      if (waFila && waFila === waNorm) return k + 1;
    }
  }
  return -1;
}

function obtenerValorFila(hoja, filaNum, columna) {
  var col = COLUMNAS_CASOS.indexOf(columna);
  if (col === -1) return '';
  return hoja.getRange(filaNum, col + 1).getValue();
}

// Escribe varias columnas de una fila de una sola vez (valores = {Columna: valor}).
function escribirFila(hoja, filaNum, valores) {
  Object.keys(valores).forEach(function (nombreCol) {
    var col = COLUMNAS_CASOS.indexOf(nombreCol);
    if (col === -1 || valores[nombreCol] === undefined) return;
    hoja.getRange(filaNum, col + 1).setValue(valores[nombreCol]);
  });
}

// Verde = pagado, amarillo = pendiente, morado = tutela — para ver de un
// vistazo el embudo de ventas.
function aplicarFormatoCondicional(hoja) {
  var ultimaFila = Math.max(hoja.getLastRow() - 1, 1);
  var colEstado = COLUMNAS_CASOS.indexOf('Estado de Pago') + 1;
  var colTutela = COLUMNAS_CASOS.indexOf('Tutela Requerida') + 1;
  var colCerrado = COLUMNAS_CASOS.indexOf('Cerrado') + 1;
  var rangoEstado = hoja.getRange(2, colEstado, ultimaFila, 1);
  var rangoTutela = hoja.getRange(2, colTutela, ultimaFila, 1);
  var rangoCerrado = hoja.getRange(2, colCerrado, ultimaFila, 1);
  var reglas = [
    SpreadsheetApp.newConditionalFormatRule().whenTextContains('PAGADO')
      .setBackground('#dcfce7').setFontColor('#166534').setRanges([rangoEstado]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextContains('PENDIENTE')
      .setBackground('#fef9c3').setFontColor('#854d0e').setRanges([rangoEstado]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('TRUE')
      .setBackground('#ede9fe').setFontColor('#5b21b6').setRanges([rangoTutela]).build(),
    SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('TRUE')
      .setBackground('#f0fdf4').setFontColor('#166534').setRanges([rangoCerrado]).build(),
  ];
  hoja.setConditionalFormatRules(reglas);
}

function respuestaJson(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function respuestaJsonp(obj, callback) {
  if (!callback) return respuestaJson(obj);
  return ContentService.createTextOutput(callback + '(' + JSON.stringify(obj) + ')')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

// ════════════════════════════════════════════════════════════════════════
//  CONTENIDO WEB — Asesores & Casos de Éxito
// ════════════════════════════════════════════════════════════════════════

function guardarAsesorEnSheet(datos) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName('Asesores');
  if (!sh) {
    sh = ss.insertSheet('Asesores');
    sh.appendRow(['ID', 'Nombre', 'Especialidad', 'Experiencia', 'Foto', 'Fecha']);
    sh.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#e8f0fe');
  }
  var id = 'A_' + Date.now();
  sh.appendRow([id, datos.nombre || '', datos.especialidad || '', datos.experiencia || '', datos.foto || '', new Date().toISOString()]);
  return respuestaJson({ ok: true, id: id });
}

function guardarCasoExitoEnSheet(datos) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName('CasosExito');
  if (!sh) {
    sh = ss.insertSheet('CasosExito');
    sh.appendRow(['ID', 'Nombre', 'Ciudad', 'Descripcion', 'Imagen', 'Fecha']);
    sh.getRange(1, 1, 1, 6).setFontWeight('bold').setBackground('#e8f0fe');
  }
  var id = 'C_' + Date.now();
  sh.appendRow([id, datos.nombre || '', datos.ciudad || '', datos.descripcion || '', datos.imagen || '', new Date().toISOString()]);
  return respuestaJson({ ok: true, id: id });
}

function eliminarFilaPorId(nombreHoja, id) {
  if (!id) return respuestaJson({ ok: false, error: 'ID requerido' });
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(nombreHoja);
  if (!sh) return respuestaJson({ ok: false, error: 'Hoja no encontrada: ' + nombreHoja });
  var vals = sh.getDataRange().getValues();
  for (var i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === String(id)) {
      sh.deleteRow(i + 1);
      return respuestaJson({ ok: true });
    }
  }
  return respuestaJson({ ok: false, error: 'ID no encontrado: ' + id });
}

// ════════════════════════════════════════════════════════════════════════
//  Helper de envío unificado — siempre usa GmailApp para que los correos
//  queden en Enviados de Gmail y sean visibles para el administrador.
//  Acepta el mismo formato objeto que tenía MailApp.sendEmail:
//  { to, subject, body?, htmlBody?, attachments?, name?, replyTo?, cc? }
// ════════════════════════════════════════════════════════════════════════
function _enviarEmail(opts) {
  var destinatario = opts.to || '';
  var asunto       = opts.subject || '';
  var cuerpo       = opts.body || '';
  var extras       = {};
  if (opts.htmlBody)     extras.htmlBody     = opts.htmlBody;
  if (opts.attachments)  extras.attachments  = opts.attachments;
  if (opts.name)         extras.name         = opts.name;
  if (opts.replyTo)      extras.replyTo      = opts.replyTo;
  if (opts.cc)           extras.cc           = opts.cc;
  if (!extras.name)      extras.name         = 'JurídicosWeb';
  if (!extras.replyTo)   extras.replyTo      = EMAIL_DESPACHO;
  GmailApp.sendEmail(destinatario, asunto, cuerpo, extras);
}

// ════════════════════════════════════════════════════════════════════════
//  CAMPAÑA EMAIL — Envío y Sync entre dispositivos
//  Orden de prioridad: 1) Brevo API (300/día, mejor deliverability)
//                      2) GmailApp (500/día por cuenta, queda en Enviados)
//                      3) MailApp  (último recurso)
// ════════════════════════════════════════════════════════════════════════

// Clave API de Brevo — se guarda en Script Properties (nunca en código).
// Pasos: Apps Script → ⚙️ Configuración del proyecto → Propiedades del script
//        → + Añadir propiedad → Nombre: BREVO_API_KEY  Valor: tu clave
var BREVO_API_KEY = PropertiesService.getScriptProperties().getProperty('BREVO_API_KEY') || '';
var BREVO_SENDER_EMAIL = 'biomarketing.salud@gmail.com'; // remitente verificado en Brevo
var BREVO_SENDER_NAME  = 'JurídicosWeb';

// Contador diario de envíos Brevo (se guarda en PropertiesService para persistir entre ejecuciones)
var BREVO_LIMITE_DIARIO = 280; // 300 del plan − 20 de margen de seguridad

function brevoDiagnostico() {
  var key = PropertiesService.getScriptProperties().getProperty('BREVO_API_KEY') || '';
  if (!key) return respuestaJson({ ok: true, brevoOk: false, sinClave: true });
  var usados = brevoUsadosHoy();
  if (usados >= BREVO_LIMITE_DIARIO) return respuestaJson({ ok: true, brevoOk: false, cuotaAgotada: true, usadosHoy: usados });
  // Ping real a Brevo: listar remitentes (no gasta cuota)
  try {
    var resp = UrlFetchApp.fetch('https://api.brevo.com/v3/senders', {
      method: 'get',
      headers: { 'api-key': key },
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code === 200) return respuestaJson({ ok: true, brevoOk: true, usadosHoy: usados });
    if (code === 401) return respuestaJson({ ok: true, brevoOk: false, sinClave: true, detalle: 'Clave API inválida (401)' });
    return respuestaJson({ ok: true, brevoOk: false, detalle: 'HTTP ' + code + ': ' + resp.getContentText().slice(0, 200) });
  } catch (e) {
    return respuestaJson({ ok: true, brevoOk: false, detalle: String(e) });
  }
}

function brevoResetContadorGas() {
  var props = PropertiesService.getScriptProperties();
  var fecha = Utilities.formatDate(new Date(), 'America/Bogota', 'yyyy-MM-dd');
  props.setProperties({ brevo_fecha: fecha, brevo_usados: '0' });
  return respuestaJson({ ok: true, usadosHoy: 0 });
}

function brevoUsadosHoy() {
  var props = PropertiesService.getScriptProperties();
  var fecha = Utilities.formatDate(new Date(), 'America/Bogota', 'yyyy-MM-dd');
  var guardada = props.getProperty('brevo_fecha');
  if (guardada !== fecha) {
    props.setProperties({ brevo_fecha: fecha, brevo_usados: '0' });
    return 0;
  }
  return parseInt(props.getProperty('brevo_usados') || '0', 10);
}

function brevoIncrementar() {
  var props = PropertiesService.getScriptProperties();
  var n = parseInt(props.getProperty('brevo_usados') || '0', 10) + 1;
  props.setProperty('brevo_usados', String(n));
}

function enviarViaBrevo(email, asunto, htmlBody, nombreRemitente) {
  if (brevoUsadosHoy() >= BREVO_LIMITE_DIARIO) {
    return { ok: false, motivo: 'cuota_brevo' };
  }
  // BCC al remitente para que el correo aparezca en Gmail (como recibido)
  // y el admin pueda verificar cada envío sin depender del panel de Brevo.
  var bccList = email !== BREVO_SENDER_EMAIL ? [{ email: BREVO_SENDER_EMAIL }] : [];
  var payload = {
    sender:  { name: nombreRemitente || BREVO_SENDER_NAME, email: BREVO_SENDER_EMAIL },
    to:      [{ email: email }],
    bcc:     bccList,
    subject: asunto,
    htmlContent: htmlBody,
    textContent: 'Por favor activa HTML en tu cliente de correo para ver este mensaje.',
    trackOpens:  'enabled',
    trackClicks: 'enabled'
  };
  try {
    var resp = UrlFetchApp.fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'api-key': BREVO_API_KEY },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    var code = resp.getResponseCode();
    if (code === 201 || code === 200) {
      brevoIncrementar();
      return { ok: true, via: 'brevo' };
    }
    var body = resp.getContentText();
    // 429 = rate limit diario de Brevo
    var cuotaBrevo = code === 429 || body.indexOf('quota') > -1 || body.indexOf('limit') > -1;
    return { ok: false, motivo: cuotaBrevo ? 'cuota_brevo' : 'error_brevo', detalle: body };
  } catch (ex) {
    return { ok: false, motivo: 'error_brevo', detalle: ex.message };
  }
}

function enviarCorreoCampana(datos) {
  var email  = datos.email  || '';
  var asunto = datos.asunto || 'Tu multa de transito tiene solucion legal';
  var html   = datos.html   || '';
  var nombre = datos.nombreRemitente || 'JurídicosWeb';
  if (!email || !email.includes('@')) return respuestaJson({ ok: false, msg: 'Email invalido' });

  // ── Canal 1: Brevo ──────────────────────────────────────────────────
  var rb = enviarViaBrevo(email, asunto, html, nombre);
  if (rb.ok) return respuestaJson({ ok: true, via: 'brevo' });

  // Si Brevo falló por cuota, lo marcamos para que el admin lo sepa
  var brevoAgotado = rb.motivo === 'cuota_brevo';

  // ── Canal 2: GmailApp (queda en Enviados) ───────────────────────────
  try {
    GmailApp.sendEmail(email, asunto,
      'Para ver este correo activa HTML en tu cliente de correo.',
      { htmlBody: html, name: nombre, replyTo: EMAIL_DESPACHO }
    );
    return respuestaJson({ ok: true, via: 'gmail', brevoAgotado: brevoAgotado });
  } catch (eg) {
    var msgG = eg.message || '';
    var cuotaGmail = /demasiadas|too many|quota|daily|limit/i.test(msgG);
    if (!cuotaGmail) {
      // error no relacionado con cuota — intentar MailApp de todas formas
    }

    // ── Canal 3: MailApp (último recurso) ─────────────────────────────
    try {
      _enviarEmail({ to: email, subject: asunto, htmlBody: html,
                          name: nombre, replyTo: EMAIL_DESPACHO });
      return respuestaJson({ ok: true, via: 'mailapp', brevoAgotado: brevoAgotado });
    } catch (em) {
      var msgM = em.message || '';
      var esQuota = /demasiadas|too many|quota|daily|limit/i.test(msgM);
      return respuestaJson({
        ok: false, msg: msgM,
        quotaExcedida: esQuota,   // frontend rota de cuenta Gmail
        brevoAgotado: brevoAgotado
      });
    }
  }
}

var SYNC_SHEET_NAME = 'CampanSync';

function syncCampanaSave(datos) {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(SYNC_SHEET_NAME) || ss.insertSheet(SYNC_SHEET_NAME);
  sh.clearContents();
  sh.getRange(1, 1).setValue(datos.data || '{}');
  sh.getRange(1, 2).setValue(new Date().toISOString());
  return respuestaJson({ ok: true });
}

function syncCampanaLoad() {
  var ss = SpreadsheetApp.openById(SHEET_ID);
  var sh = ss.getSheetByName(SYNC_SHEET_NAME);
  if (!sh || sh.getLastRow() < 1) return respuestaJson({ ok: true, data: null });
  var raw = sh.getRange(1, 1).getValue();
  return respuestaJson({ ok: true, data: raw || null });
}

// ════════════════════════════════════════════════════════════════════════
//  EPAYCO — Crear sesión de pago (Smart Checkout v2)
//  La PRIVATE_KEY solo existe aquí (servidor), nunca en el frontend.
// ════════════════════════════════════════════════════════════════════════

var EPAYCO_PUBLIC_KEY  = '347e56166b7cbd26c7257d8689033fba';
var EPAYCO_PRIVATE_KEY = '8e827207ff648af1c6cca6183bfaecdc';
var EPAYCO_CUST_ID     = '1595409';
var EPAYCO_TEST        = false; // cambiar a true para pruebas

function crearSesionEpayco(datos) {
  try {
    // 1. Login → obtener token
    var loginResp = UrlFetchApp.fetch('https://apify.epayco.co/login', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({}),
      headers: {
        'Authorization': 'Basic ' + Utilities.base64Encode(EPAYCO_PUBLIC_KEY + ':' + EPAYCO_PRIVATE_KEY)
      },
      muteHttpExceptions: true
    });
    var loginData = JSON.parse(loginResp.getContentText());
    var token = loginData.token || '';
    if (!token) {
      return respuestaJson({ ok: false, error: 'ePayco login fallido: ' + (loginData.textResponse || loginResp.getResponseCode()) });
    }

    // 2. Crear sesión de pago
    var monto = (datos.monto === 49000 || datos.monto === 79000) ? datos.monto : 79000;
    var body = {
      test: EPAYCO_TEST,
      ip: '127.0.0.1',
      name: 'JurídicosWeb',
      description: datos.descripcion || 'Activar y radicar multas - JurídicosWeb',
      invoice: 'JW-' + new Date().getTime(),
      currency: 'COP',
      amount: monto,
      taxBase: 0,
      tax: 0,
      taxIco: 0,
      country: 'CO',
      lang: 'ES',
      checkout_version: '2',
      response: 'https://juridicosweb.com/?pago=epayco',
      confirmation: 'https://juridicosweb.com/?pago=epayco',
      extra1: datos.nombre || '',
      extra2: datos.cedula || '',
      extra3: datos.whatsapp || '',
      billing: {
        email: datos.email || '',
        name: datos.nombre || '',
        address: 'Colombia',
        typeDoc: 'CC',
        numberDoc: (datos.cedula || '').replace(/\D/g, '')
      }
    };

    var sesionResp = UrlFetchApp.fetch('https://apify.epayco.co/payment/session/create', {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(body),
      headers: { 'Authorization': 'Bearer ' + token },
      muteHttpExceptions: true
    });
    var sesionData = JSON.parse(sesionResp.getContentText());
    var sessionId = (sesionData.data && sesionData.data.sessionId) ? sesionData.data.sessionId : (sesionData.sessionId || '');

    if (!sessionId) {
      return respuestaJson({ ok: false, error: 'Sin sessionId: ' + sesionResp.getContentText().slice(0, 200) });
    }
    return respuestaJson({ ok: true, sessionId: sessionId, test: EPAYCO_TEST });

  } catch (e) {
    return respuestaJson({ ok: false, error: 'Error ePayco: ' + e.message });
  }
}

// ── Registro de Pago por Nequi/WhatsApp ──────────────────────────────────────
function registrarPagoNequi(datos) {
  try {
    var planLabel = datos.plan === 'garantia'
      ? 'Garantía – Adelanto $' + (datos.montoTotal || 10000)
      : datos.plan === 'masivo'
        ? 'Masivo – $79.000'
        : 'Individual – $49.000/multa';

    var leadDatos = {
      cedula:   datos.cedula   || '',
      nombres:  datos.nombres  || '',
      apellidos: datos.apellidos || '',
      placa:    datos.placa    || '',
      whatsapp: datos.whatsapp || '',
      email:    datos.email    || '',
      plan:     planLabel,
      montoTotal: datos.montoTotal || 10000,
      multasSeleccionadas: datos.numMultas || 1,
      estadoPago: 'Pago Nequi Pendiente',
      fuente: 'nequi_whatsapp',
    };

    var result = guardarLead(leadDatos);

    // Notificar al admin por correo
    try {
      var adminEmail = PropertiesService.getScriptProperties().getProperty('ADMIN_EMAIL') || 'biomarketing.salud@gmail.com';
      _enviarEmail({
        to: adminEmail,
        subject: '💸 Pago Nequi recibido – ' + (datos.nombres || '') + ' ' + (datos.apellidos || ''),
        body: [
          'Cliente: ' + (datos.nombres || '') + ' ' + (datos.apellidos || ''),
          'Cédula: ' + (datos.cedula || ''),
          'WhatsApp: ' + (datos.whatsapp || ''),
          'Plan: ' + planLabel,
          'Monto enviado: $' + (datos.montoTotal || 10000),
          '',
          'Revisar en el panel admin → Pagos Nequi',
        ].join('\n'),
      });
    } catch(mailErr) {}

    return result;
  } catch(err) {
    return respuestaJson({ ok: false, error: String(err) });
  }
}

// ── Compromiso de Pago – Plan Garantía ───────────────────────────────────────
function guardarCompromisoGarantia(datos) {
  try {
    var nombre    = datos.nombre    || '';
    var cedula    = datos.cedula    || '';
    var email     = datos.email     || '';
    var whatsapp  = datos.whatsapp  || '';
    var numMultas = datos.numMultas || 1;
    var firma64   = datos.firma     || ''; // data:image/png;base64,...
    var fecha     = datos.fecha     || Utilities.formatDate(new Date(), 'America/Bogota', 'dd/MM/yyyy');

    // 1. Guardar registro en hoja Compromisos
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var hoja = ss.getSheetByName('Compromisos') || ss.insertSheet('Compromisos');
    if (hoja.getLastRow() === 0) {
      hoja.appendRow(['Fecha','Nombre','Cedula','Email','WhatsApp','NumMultas','DriveUrl']);
    }

    // 2. Guardar imagen firma en Drive
    var driveUrl = '';
    if (firma64 && firma64.indexOf('base64,') > -1) {
      var base64Data = firma64.split('base64,')[1];
      var blob = Utilities.newBlob(Utilities.base64Decode(base64Data), 'image/png', 'firma_' + cedula + '_' + fecha.replace(/\//g,'-') + '.png');
      var folder = DriveApp.getFoldersByName('Compromisos Garantia').hasNext()
        ? DriveApp.getFoldersByName('Compromisos Garantia').next()
        : DriveApp.createFolder('Compromisos Garantia');
      var file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      driveUrl = file.getUrl();
    }

    hoja.appendRow([fecha, nombre, cedula, email, whatsapp, numMultas, driveUrl]);

    // 3. Enviar copia por correo al cliente
    if (email) {
      var total10k = '$' + (10000 * numMultas).toLocaleString();
      var cuerpo = '<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">'
        + '<div style="background:#4c1d95;color:#fff;padding:24px;border-radius:12px 12px 0 0;text-align:center">'
        + '<h2 style="margin:0">Compromiso de Pago</h2>'
        + '<p style="margin:6px 0 0;opacity:.85">JurídicosWeb · juridicosweb.com</p>'
        + '</div>'
        + '<div style="background:#f9f9f9;padding:24px;border-radius:0 0 12px 12px">'
        + '<p>Hola <strong>' + nombre + '</strong>,</p>'
        + '<p>Adjuntamos tu <strong>Compromiso de Pago</strong> firmado el <strong>' + fecha + '</strong>.</p>'
        + '<table style="width:100%;border-collapse:collapse;margin:16px 0">'
        + '<tr><td style="padding:8px;background:#ede9fe;border-radius:6px"><strong>Multas a eliminar:</strong></td><td style="padding:8px">' + numMultas + '</td></tr>'
        + '<tr><td style="padding:8px"><strong>Cédula:</strong></td><td style="padding:8px">' + cedula + '</td></tr>'
        + '<tr><td style="padding:8px;background:#ede9fe;border-radius:6px"><strong>Pago hoy (adelanto):</strong></td><td style="padding:8px">' + total10k + '</td></tr>'
        + '<tr><td style="padding:8px"><strong>Pago al eliminar:</strong></td><td style="padding:8px">$98.900 por cada multa eliminada</td></tr>'
        + '</table>'
        + '<div style="background:#dcfce7;border-left:4px solid #16a34a;padding:12px;border-radius:6px;margin:16px 0">'
        + '<strong>Garantía:</strong> Solo pagas los $98.900 cuando la multa quede oficialmente eliminada. Si no se elimina, no pagas nada adicional.'
        + '</div>'
        + (driveUrl ? '<p><a href="' + driveUrl + '" style="color:#4c1d95">Ver firma guardada</a></p>' : '')
        + '<p style="font-size:12px;color:#666">Este correo es tu constancia oficial. Consérvalo.</p>'
        + '</div></div>';

      GmailApp.sendEmail(email, 'Tu Compromiso de Pago – JurídicosWeb', '', {
        htmlBody: cuerpo,
        name: 'JurídicosWeb'
      });
    }

    return respuestaJson({ ok: true, driveUrl: driveUrl });
  } catch(e) {
    return respuestaJson({ ok: false, error: e.message });
  }
}

// ── Mover lead a etapa manual (drag & drop desde admin) ──────────────────────
function moverEtapaManual(datos) {
  if (!datos.cedula && !datos.email && !datos.whatsapp) return respuestaJson({ ok: false, error: 'Falta identificador' });
  if (!datos.etapa) return respuestaJson({ ok: false, error: 'Falta etapa destino' });
  var etapasValidas = ['consultaron', 'dejaron_datos', 'firmaron', 'pagaron'];
  if (etapasValidas.indexOf(datos.etapa) === -1) return respuestaJson({ ok: false, error: 'Etapa inválida' });

  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email, datos.whatsapp);
  if (fila === -1) return respuestaJson({ ok: false, error: 'No se encontró el caso' });

  var valores = { 'Etapa Manual': datos.etapa };
  // Si mueven a "pagaron" manualmente, también confirmar pago
  if (datos.etapa === 'pagaron') {
    valores['Pago OK'] = 'TRUE';
    valores['Estado de Pago'] = 'Confirmado manual';
  }
  // Si mueven a "firmaron" manualmente, marcar firmado
  if (datos.etapa === 'firmaron') {
    valores['Firmado'] = 'TRUE';
  }
  escribirFila(hoja, fila, valores);
  return respuestaJson({ ok: true });
}

// ── Cliente envió comprobante Nequi — avisa al admin ─────────────────────────
function notificarComprobanteNequi(datos) {
  if (!datos.cedula && !datos.email && !datos.whatsapp) return respuestaJson({ ok: false, error: 'Falta identificador' });
  var hoja = obtenerOCrearHoja(SHEET_CASOS, COLUMNAS_CASOS);
  var fila = buscarFilaPorCedulaOEmail(hoja, datos.cedula, datos.email, datos.whatsapp);
  if (fila !== -1) {
    escribirFila(hoja, fila, {
      'Comprobante Nequi': 'Enviado ' + new Date().toLocaleString('es-CO'),
      'Etapa Manual': 'pagaron'
    });
  }
  return respuestaJson({ ok: true });
}


// ── Extracción automática de datos desde captura de pantalla del SIMIT ────────
// Usa Gemini 1.5 Flash (gratis en Google AI Studio) para leer la imagen y
// devolver los campos estructurados listos para rellenar el formulario de multas.
// Requiere: Apps Script → Propiedades del proyecto → agregar clave GEMINI_API_KEY
// Obtén la clave gratis en: https://aistudio.google.com/app/apikey
function extraerDatosSimit(datos) {
  var apiKey = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!apiKey) return respuestaJson({ ok: false, error: 'Agrega GEMINI_API_KEY en las propiedades del script' });
  var b64 = datos.imagenBase64 || '';
  if (!b64) return respuestaJson({ ok: false, error: 'No se recibió imagen' });
  var base64Data = b64.replace(/^data:image\/[^;]+;base64,/, '');
  var mimeType   = (b64.match(/^data:(image\/[^;]+);base64,/) || [])[1] || 'image/png';
  var prompt = 'Eres un asistente jurídico colombiano. Extrae los datos de esta captura del SIMIT y devuelve SOLO un JSON válido con estas claves exactas (vacío "" si no encuentras el dato):\n{"comparendo":"número completo del comparendo","fecha":"fecha infracción dd/mm/aaaa","direccion":"dirección en mayúsculas","fechaNotif":"fecha notificación dd/mm/aaaa","secretaria":"nombre secretaría/municipio tránsito","agente":"nombre completo del agente","codigo":"código infracción ej D04","descripcion":"descripción completa infracción","placa":"placa vehículo mayúsculas","numResol":"número de resolución","fechaResol":"fecha resolución dd/mm/aaaa","ciudad":"ciudad organismo tránsito","esFoto":"si/no/nose según Comparendo electrónico S o N","valor":"valor multa solo números"}\nDevuelve ÚNICAMENTE el JSON sin markdown ni texto adicional.';
  var payload = {
    contents: [{ parts: [{ text: prompt },{ inline_data: { mime_type: mimeType, data: base64Data } }]}],
    generationConfig: { temperature: 0, maxOutputTokens: 1024 }
  };
  // Intentar modelos en orden hasta que uno funcione
  var modelos = ['gemini-2.5-flash', 'gemini-2.5-flash-8b', 'gemini-3.8-flash'];
  var baseUrl = 'https://generativelanguage.googleapis.com/v1beta/models/';
  var ultimoError = '';
  for (var m = 0; m < modelos.length; m++) {
    var url = baseUrl + modelos[m] + ':generateContent?key=' + apiKey;
    for (var intento = 1; intento <= 2; intento++) {
      try {
        var resp = UrlFetchApp.fetch(url,
          { method: 'POST', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true }
        );
        var rawText = resp.getContentText();
        var result = JSON.parse(rawText);
        if (result.error) {
          var code = result.error.code;
          ultimoError = result.error.message + ' (código ' + code + ')';
          if (code === 404) break; // modelo no disponible → probar el siguiente
          if ((code === 503 || code === 429) && intento < 2) {
            Utilities.sleep(3000);
            continue;
          }
          break; // otro error → probar siguiente modelo
        }
        var candidate = (result.candidates || [])[0];
        if (!candidate) { ultimoError = 'Sin candidatos'; break; }
        var parts = ((candidate.content || {}).parts || []);
        var text = (parts[0] || {}).text || '';
        text = text.replace(/```json\n?|\n?```/g,'').trim();
        var parsed = JSON.parse(text);
        return respuestaJson({ ok: true, datos: parsed, modelo: modelos[m] });
      } catch(e) {
        ultimoError = String(e);
        if (intento < 2) { Utilities.sleep(2000); continue; }
      }
    }
  }
  return respuestaJson({ ok: false, error: 'Gemini: ' + ultimoError });
}

// ══════════════════════════════════════════════════════════════════
// CONSULTA REAL AL SIMIT por cédula — sin costo, usa UrlFetchApp
// ══════════════════════════════════════════════════════════════════
function consultarSimitCedula(datos) {
  var cedula = (datos.cedula || '').replace(/\D/g, '');
  if (!cedula) return respuestaJson({ ok: false, error: 'Falta la cédula' });

  // ── Intento 1: API REST de FCM/SIMIT ──────────────────────────────
  var endpoints = [
    {
      url: 'https://www.fcm.org.co/simit/rest/simulacion/estadocuenta/' + cedula,
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; JuridicosWeb/1.0)',
        'Origin': 'https://www.simit.org.co',
        'Referer': 'https://www.simit.org.co/'
      }
    },
    {
      url: 'https://www.simit.org.co/rest/estadocuenta/' + cedula,
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; JuridicosWeb/1.0)'
      }
    }
  ];

  var ultimoError = '';

  for (var ei = 0; ei < endpoints.length; ei++) {
    var ep = endpoints[ei];
    try {
      var resp = UrlFetchApp.fetch(ep.url, {
        method: ep.method,
        headers: ep.headers,
        muteHttpExceptions: true,
        followRedirects: true
      });
      var code = resp.getResponseCode();
      var body = resp.getContentText('UTF-8');

      if (code !== 200) { ultimoError = 'HTTP ' + code + ' en ' + ep.url; continue; }

      // Intentar parsear como JSON directo
      var json;
      try { json = JSON.parse(body); } catch(e) { ultimoError = 'JSON inválido: ' + body.substring(0, 200); continue; }

      return _parsearRespuestaSimit(cedula, json);

    } catch (e) {
      ultimoError = String(e);
    }
  }

  // ── Intento 2: Scraping HTML del formulario de SIMIT ─────────────
  try {
    var htmlResp = UrlFetchApp.fetch('https://www.simit.org.co/estadoCuenta/consultarEstadoCuenta', {
      method: 'POST',
      payload: 'numeroDocumento=' + cedula + '&tipoDocumento=1',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://www.simit.org.co/'
      },
      muteHttpExceptions: true,
      followRedirects: true
    });
    var htmlCode = htmlResp.getResponseCode();
    var html = htmlResp.getContentText('UTF-8');

    if (htmlCode === 200 && html.length > 500) {
      var multas = _parsearHtmlSimit(html);
      return respuestaJson({ ok: true, fuente: 'html', cedula: cedula, multas: multas, total: multas.length });
    }
    ultimoError = 'HTML: HTTP ' + htmlCode;
  } catch (e2) {
    ultimoError += ' | HTML: ' + String(e2);
  }

  return respuestaJson({ ok: false, error: ultimoError, cedula: cedula });
}

function _parsearRespuestaSimit(cedula, json) {
  // La respuesta de FCM puede ser un array de comparendos o un objeto con propiedad
  var items = Array.isArray(json) ? json : (json.comparendos || json.multas || json.data || json.resultado || []);
  if (!Array.isArray(items)) items = json ? [json] : [];

  var multas = items.map(function(m) {
    return {
      comparendo:   m.numeroComparendo  || m.comparendo   || m.id              || '',
      fecha:        m.fechaInfraccion   || m.fecha         || m.fechaComparendo || '',
      secretaria:   m.secretaria        || m.organismo     || m.entidad         || '',
      ciudad:       m.municipio         || m.ciudad        || '',
      infraccion:   m.descripcionInfra  || m.descripcion   || m.codigoInfraccion || '',
      valor:        m.valorMulta        || m.valor         || m.monto           || 0,
      placa:        m.placa             || m.vehiculo      || '',
      estado:       m.estado            || m.estadoComparendo || '',
      esFoto:       (m.comparendoElectronico || m.esFoto || '').toString().toUpperCase() === 'S' || false,
      fechaNotif:   m.fechaNotificacion || m.fechaNotif    || ''
    };
  });

  return respuestaJson({ ok: true, fuente: 'api', cedula: cedula, multas: multas, total: multas.length });
}

function _parsearHtmlSimit(html) {
  var multas = [];
  // Buscar filas de tabla con datos de comparendos
  var filaRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  var celdaRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
  var match;
  while ((match = filaRe.exec(html)) !== null) {
    var fila = match[1];
    var celdas = [];
    var cm;
    while ((cm = celdaRe.exec(fila)) !== null) {
      celdas.push(cm[1].replace(/<[^>]+>/g, '').trim());
    }
    if (celdas.length >= 4 && /\d{4,}/.test(celdas[0])) {
      multas.push({
        comparendo:  celdas[0] || '',
        fecha:       celdas[1] || '',
        secretaria:  celdas[2] || '',
        infraccion:  celdas[3] || '',
        valor:       celdas[4] || '0',
        estado:      celdas[5] || '',
        ciudad:      celdas[2] || ''
      });
    }
  }
  return multas;
}

