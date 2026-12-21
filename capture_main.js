(function () {
  "use strict";

  if (window.__gfDailyExporterInstalled) return;
  window.__gfDailyExporterInstalled = true;

  const MSG_SOURCE = "gf-daily-exporter";
  const isCalendarEndpoint = (url) =>
    url.includes("GetCalendarGraph") || url.includes("GetCalendarPicker");

  function emitLog(text) {
    try {
      window.postMessage(
        { source: MSG_SOURCE, kind: "log", text: String(text) },
        window.location.origin
      );
    } catch (_) {}
  }

  emitLog(`capture_main ready on ${window.location.pathname}${window.location.search.slice(0, 60)}`);

  function bodyToString(body) {
    if (!body) return "";
    if (typeof body === "string") return body;
    if (body instanceof URLSearchParams) return body.toString();
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      const params = new URLSearchParams();
      for (const [k, v] of body.entries()) {
        if (typeof v === "string") params.append(k, v);
      }
      return params.toString();
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      try {
        return new TextDecoder("utf-8").decode(body);
      } catch (_) {
        return "";
      }
    }
    return String(body);
  }

  function emitCapture(url, reqBody, respText) {
    try {
      window.postMessage(
        {
          source: MSG_SOURCE,
          kind: "capture",
          url: String(url || ""),
          reqBody: String(reqBody || ""),
          respText: String(respText || ""),
        },
        window.location.origin
      );
    } catch (_) {}
  }

  function shortUrl(url) {
    const idx = url.indexOf("FlightsFrontendService/");
    if (idx !== -1) return url.slice(idx + "FlightsFrontendService/".length, idx + 100);
    return url.slice(0, 100);
  }

  // Passive XMLHttpRequest observer
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__gfUrl = typeof url === "string" ? url : url && url.href ? url.href : "";
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    const url = this.__gfUrl || "";
    const isCalendar = isCalendarEndpoint(url);
    const isFlightsRpc = isCalendar || url.includes("FlightsFrontendService");
    if (isFlightsRpc) {
      const reqBody = bodyToString(body);
      this.addEventListener("load", function () {
        let text = "";
        try {
          if (!this.responseType || this.responseType === "text") {
            text = this.responseText || "";
          }
        } catch (_) {}
        emitLog(`XHR ${shortUrl(url)} status=${this.status} req=${reqBody.length}B resp=${text.length}B`);
        if (isCalendar && this.status === 200 && text) {
          emitCapture(url, reqBody, text);
        }
      });
    }
    return origSend.apply(this, arguments);
  };

  // Passive fetch observer
  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (input, init) {
      const url =
        typeof input === "string"
          ? input
          : input && typeof input.url === "string"
          ? input.url
          : "";
      const isCalendar = isCalendarEndpoint(url);
      const isFlightsRpc = isCalendar || url.includes("FlightsFrontendService");

      let reqBodyPromise = null;
      if (isFlightsRpc) {
        if (init && init.body !== undefined) {
          if (typeof Blob !== "undefined" && init.body instanceof Blob) {
            reqBodyPromise = init.body.text().catch(function () { return ""; });
          } else {
            reqBodyPromise = Promise.resolve(bodyToString(init.body));
          }
        } else if (typeof Request !== "undefined" && input instanceof Request) {
          reqBodyPromise = input.clone().text().catch(function () { return ""; });
        } else {
          reqBodyPromise = Promise.resolve("");
        }
      }

      const promise = origFetch.apply(this, arguments);
      if (isFlightsRpc) {
        promise
          .then(function (resp) {
            if (!resp) return;
            Promise.all([reqBodyPromise, resp.clone().text().catch(function () { return ""; })])
              .then(function (pair) {
                emitLog(`fetch ${shortUrl(url)} status=${resp.status} req=${pair[0].length}B resp=${pair[1].length}B`);
                if (isCalendar && resp.ok && pair[1]) {
                  emitCapture(url, pair[0], pair[1]);
                }
              })
              .catch(function () {});
          })
          .catch(function (err) {
            emitLog(`fetch error ${shortUrl(url)}: ${err && err.message ? err.message : err}`);
          });
      }
      return promise;
    };
  }
})();
