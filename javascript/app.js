const pdfUrl = "../config/guide.pdf";
const pdfJsBase = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/";
const container = document.getElementById("pdf-content");
const documentStatus = document.getElementById("document-status");
const pageJumpForm = document.getElementById("page-jump-form");
const pageJumpInput = document.getElementById("page-jump-input");
const pageJumpStatus = document.getElementById("page-jump-status");
const maxCachedPages = 6;
const maxCanvasPixels = 3_000_000;
const nearbyPages = new Set();
const renderedPages = new Map();
const pendingPages = new Map();
const hotspotsByPage = new Map();
let pdfDocument = null;
let renderingPage = null;
let activeJumpPage = null;
let hotspotsPromise;

const defaultHotspotStyle = {
    visible: false
};
let hotspotStyle = defaultHotspotStyle;

const audioPlayer = {
    current: null,
    play(src) {
        this.stop();
        const audio = new Audio(src);
        this.current = audio;
        audio.onended = () => { if (this.current === audio) this.current = null; };
        audio.play().catch(error => {
            if (error?.name !== "AbortError") {
                console.error("Error playing audio:", error);
                setPageJumpStatus("No se pudo reproducir el audio. Inténtalo de nuevo.", "is-error");
            }
        });
    },
    stop() {
        if (!this.current) return;
        this.current.onended = null;
        this.current.pause();
        this.current.currentTime = 0;
        this.current = null;
    }
};

async function loadHotspots() {
    try {
        const response = await fetch("../config/hotspots.json");
        if (!response.ok) throw new Error(`Hotspots: HTTP ${response.status}`);
        const config = await response.json();
        hotspotStyle = { ...defaultHotspotStyle, ...config.hotspotStyle };
        for (const page of config.pages) hotspotsByPage.set(page.page, page.hotspots);
    } catch (error) {
        console.error("Error loading audio zones:", error);
        documentStatus.hidden = false;
        documentStatus.textContent = "La guía está disponible, pero no se pudieron cargar las zonas de audio. Recarga la página para reintentarlo.";
    }
}

function createLoader(pageDiv) {
    const loader = document.createElement("div");
    loader.className = "page-loader";
    loader.innerHTML = '<div class="spinner" aria-hidden="true"></div>' +
        `<span class="sr-only">Cargando página ${pageDiv.dataset.pageNumber}</span>`;
    pageDiv.appendChild(loader);
    return loader;
}

async function renderPDF() {
    if (!window.pdfjsLib) throw new Error("No se pudo cargar PDF.js.");
    pdfjsLib.GlobalWorkerOptions.workerSrc = `${pdfJsBase}pdf.worker.min.js`;
    // A stable URL permits HTTP caching. Range support must also be enabled on the server.
    const loadingTask = pdfjsLib.getDocument({
        url: pdfUrl,
        disableAutoFetch: true,
        disableStream: true,
        rangeChunkSize: 1048576,
        cMapUrl: `${pdfJsBase}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${pdfJsBase}standard_fonts/`
    });
    loadingTask.onProgress = ({ loaded, total }) => {
        if (pdfDocument) return;
        const megabytes = (loaded / 1024 / 1024).toFixed(1);
        const progress = total > 0 ? ` (${Math.min(100, Math.round(loaded / total * 100))} %)` : "";
        const message = `Cargando guía: ${megabytes} MB${progress}…`;
        documentStatus.textContent = message;
        setPageJumpStatus(message);
    };
    let loadTimer;
    const loadTimeout = new Promise((_, reject) => {
        loadTimer = setTimeout(() => {
            reject(new Error("La carga del PDF excedió dos minutos."));
            void loadingTask.destroy().catch(() => {});
        }, 120000);
    });
    try {
        pdfDocument = await Promise.race([loadingTask.promise, loadTimeout]);
    } finally {
        clearTimeout(loadTimer);
    }
    documentStatus.textContent = "Preparando las páginas de la guía…";
    const firstPage = await pdfDocument.getPage(1);
    const viewport = firstPage.getViewport({ scale: 1 });
    const fragment = document.createDocumentFragment();
    for (let number = 1; number <= pdfDocument.numPages; number++) {
        const pageDiv = document.createElement("div");
        pageDiv.className = "page";
        pageDiv.dataset.pageNumber = String(number);
        pageDiv.style.aspectRatio = `${viewport.width}/${viewport.height}`;
        pageDiv.setAttribute("aria-label", `Página ${number}`);
        pageDiv.setAttribute("aria-busy", "true");
        createLoader(pageDiv);
        fragment.appendChild(pageDiv);
    }
    container.appendChild(fragment);
    documentStatus.hidden = true;
    hotspotsPromise = loadHotspots();
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const number = Number(entry.target.dataset.pageNumber);
            if (entry.isIntersecting) {
                nearbyPages.add(number);
                queuePageRender(number);
            } else {
                nearbyPages.delete(number);
                pendingPages.delete(number);
            }
        }
        trimPageCache();
    }, { rootMargin: "500px 0px", threshold: 0 });
    for (const pageDiv of container.children) observer.observe(pageDiv);
    setupPageJumpSelector(pdfDocument.numPages);
}

function setPageJumpStatus(message, tone = "") {
    pageJumpStatus.textContent = message;
    pageJumpStatus.className = tone ? `page-jump-status ${tone}` : "page-jump-status";
}

function setupPageJumpSelector(total) {
    pageJumpInput.max = String(total);
    pageJumpInput.disabled = false;
    pageJumpForm.querySelector("button").disabled = false;
    setPageJumpStatus(`${total} páginas · Elige por dónde continuar.`);
    pageJumpForm.addEventListener("submit", event => {
        event.preventDefault();
        jumpToPage(Number(pageJumpInput.value));
    });
}

function getPageElement(number) { return container.children[number - 1]; }

function jumpToPage(number) {
    if (!pdfDocument || !Number.isInteger(number) || number < 1 || number > pdfDocument.numPages) {
        setPageJumpStatus(`Elige una página entre 1 y ${pdfDocument.numPages}.`, "is-error");
        return;
    }
    activeJumpPage = number;
    setPageJumpStatus(`Preparando la página ${number}…`);
    // Scroll directly: smooth scrolling would enqueue every intermediate page.
    getPageElement(number).scrollIntoView({ behavior: "instant", block: "start" });
    queuePageRender(number, true);
    if (renderedPages.has(number)) setPageJumpStatus(`La página ${number} está lista.`, "is-success");
}

function queuePageRender(number, priority = false) {
    if (renderedPages.has(number) || renderingPage === number) return;
    pendingPages.set(number, priority || pendingPages.get(number) || false);
    // Batch observer notifications before selecting the closest visible page.
    queueMicrotask(processRenderQueue);
}

async function processRenderQueue() {
    if (renderingPage !== null || !pendingPages.size) return;
    const distance = number => {
        if (pendingPages.get(number)) return -1;
        const rect = getPageElement(number).getBoundingClientRect();
        return Math.max(0, -rect.bottom, rect.top - window.innerHeight);
    };
    const number = [...pendingPages.keys()].sort((a, b) => distance(a) - distance(b))[0];
    pendingPages.delete(number);
    renderingPage = number;
    await renderPage(number);
    renderingPage = null;
    trimPageCache();
    // A resize during rendering needs a new canvas at the current width.
    if (renderedPages.has(number) && Math.abs(renderedPages.get(number) - getPageElement(number).clientWidth) > 1) {
        releasePage(number);
        if (nearbyPages.has(number)) queuePageRender(number);
    }
    void processRenderQueue();
}

async function renderPage(number) {
    const pageDiv = getPageElement(number);
    let page;
    let canvas;
    pageDiv.classList.add("is-rendering");
    try {
        page = await pdfDocument.getPage(number);
        const baseViewport = page.getViewport({ scale: 1 });
        pageDiv.style.aspectRatio = `${baseViewport.width}/${baseViewport.height}`;
        const width = pageDiv.clientWidth;
        const density = Math.min(window.devicePixelRatio || 1, 1.5);
        const scale = Math.min(width * density / baseViewport.width,
            Math.sqrt(maxCanvasPixels / (baseViewport.width * baseViewport.height)));
        const viewport = page.getViewport({ scale });
        canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", `Contenido de la página ${number}`);
        await page.render({ canvasContext: canvas.getContext("2d", { alpha: false }), viewport }).promise;
        pageDiv.appendChild(canvas);
        pageDiv.querySelector(".page-loader")?.remove();
        pageDiv.classList.add("rendered");
        pageDiv.setAttribute("aria-busy", "false");
        renderedPages.set(number, width);
        await hotspotsPromise;
        createHotspots(pageDiv, number);
        if (activeJumpPage === number) setPageJumpStatus(`La página ${number} está lista.`, "is-success");
    } catch (error) {
        console.error(`Error rendering PDF page ${number}:`, error);
        if (canvas) { canvas.remove(); canvas.width = canvas.height = 0; }
        renderedPages.delete(number);
        pageDiv.setAttribute("aria-busy", "false");
        const loader = pageDiv.querySelector(".page-loader") || createLoader(pageDiv);
        loader.replaceChildren();
        const message = document.createElement("span");
        message.textContent = `No se pudo cargar la página ${number}.`;
        const retry = document.createElement("button");
        retry.className = "btn btn-primary";
        retry.textContent = "Reintentar";
        retry.addEventListener("click", () => {
            loader.remove();
            createLoader(pageDiv);
            pageDiv.setAttribute("aria-busy", "true");
            queuePageRender(number, true);
        });
        loader.append(message, retry);
        if (activeJumpPage === number) setPageJumpStatus(message.textContent, "is-error");
    } finally {
        pageDiv.classList.remove("is-rendering");
        page?.cleanup();
    }
}

function releasePage(number) {
    const pageDiv = getPageElement(number);
    const canvas = pageDiv.querySelector("canvas");
    if (canvas) { canvas.remove(); canvas.width = canvas.height = 0; }
    pageDiv.querySelectorAll(".hotspot").forEach(zone => zone.remove());
    pageDiv.classList.remove("rendered");
    pageDiv.setAttribute("aria-busy", "true");
    if (!pageDiv.querySelector(".page-loader")) createLoader(pageDiv);
    renderedPages.delete(number);
}

function trimPageCache() {
    for (const number of renderedPages.keys()) {
        if (renderedPages.size <= maxCachedPages) break;
        if (!nearbyPages.has(number) && number !== renderingPage) releasePage(number);
    }
}

function createHotspots(pageDiv, number) {
    for (const hotspot of hotspotsByPage.get(number) || []) {
        const zone = document.createElement("button");
        zone.type = "button";
        zone.className = "hotspot";
        zone.classList.toggle("hotspot-visible", hotspotStyle.visible);
        zone.setAttribute("aria-label", `Reproducir audio: ${hotspot.id.replaceAll("-", " ")}`);
        zone.style.left = `${hotspot.x * 100}%`;
        zone.style.top = `${hotspot.y * 100}%`;
        zone.style.width = `${hotspot.width * 100}%`;
        zone.style.height = `${hotspot.height * 100}%`;
        zone.addEventListener("click", () => audioPlayer.play(hotspot.audio));
        pageDiv.appendChild(zone);
    }
}

let resizeTimer;
let lastWidth = container.clientWidth;
new ResizeObserver(() => {
    if (container.clientWidth === lastWidth) return;
    lastWidth = container.clientWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        for (const number of [...renderedPages.keys()]) {
            if (number !== renderingPage) releasePage(number);
        }
        for (const number of nearbyPages) queuePageRender(number);
    }, 180);
}).observe(container);

renderPDF().catch(error => {
    console.error("Error loading PDF:", error);
    documentStatus.hidden = false;
    documentStatus.textContent = "No se pudo abrir la guía. Comprueba tu conexión y recarga la página.";
    setPageJumpStatus("Documento no disponible.", "is-error");
});
