import { beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import ExcelJS from "exceljs";
import { Types } from "mongoose";
import { app } from "../api/app.js";
import { getRifaModel } from "../api/models/Rifa.js";
import Transferencia from "../api/models/Transferencia.js";
import Gato from "../api/models/Gato.js";
import { semearUtmTags } from "../api/services/utm.service.js";
import { textoSeguroPlanilha } from "../api/utils/planilha.js";
import { criarUsuario } from "./helpers.js";

let admin: string;
let comum: string;

const comToken = (token: string) => ({
    get: (url: string) => request(app).get(url).set("Authorization", `Bearer ${token}`),
    post: (url: string, body: object) => request(app).post(url).set("Authorization", `Bearer ${token}`).send(body),
    patch: (url: string, body: object) => request(app).patch(url).set("Authorization", `Bearer ${token}`).send(body),
    delete: (url: string) => request(app).delete(url).set("Authorization", `Bearer ${token}`),
});

const interno = () => ({
    sincronizar: (body: object) =>
        request(app).post("/financeiro/interno/mercadopago").set("x-internal-secret", process.env.MERCADOPAGO_BACKEND_INTERNAL_SECRET!).send(body),
    listar: (query: string) =>
        request(app).get(`/financeiro/interno/transferencias?${query}`).set("x-internal-secret", process.env.MERCADOPAGO_BACKEND_INTERNAL_SECRET!),
});

const pagamentoMP = (extra: object = {}) => ({
    mercadoPagoId: `mp-${Math.random().toString(36).slice(2)}`,
    valor: 50,
    status: "APROVADO",
    metodoPagamento: "MERCADO_PAGO",
    tipo: "ENTRADA",
    nomeDoador: "Ana",
    dataConfirmacao: new Date().toISOString(),
    utmSource: "", utmMedium: "", utmCampaign: "",
    ...extra,
});

const lancamento = (extra: object = {}) => ({
    valor: 10,
    tipo: "ENTRADA",
    metodoPagamento: "PIX",
    status: "APROVADO",
    nomeDoador: "Bia",
    dataConfirmacao: "2026-03-10",
    ...extra,
});

const GCLID_A = "Cj0KCQiA_gclid-exemplo-AAAA";
const GCLID_B = "Cj0KCQiA_gclid-exemplo-BBBB";

/** Lê a resposta binária do supertest como Buffer. */
const binario = (res: any, callback: (err: Error | null, body: Buffer) => void) => {
    const partes: Buffer[] = [];
    res.on("data", (parte: Buffer) => partes.push(Buffer.from(parte)));
    res.on("end", () => callback(null, Buffer.concat(partes)));
};

const exportar = (token: string, query: string) =>
    comToken(token).get(`/financeiro/exportar.xlsx?${query}`).buffer(true).parse(binario);

const lerPlanilha = async (buffer: Buffer) => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);
    return workbook;
};

const criarGato = async (nome = "Mingau") => {
    const { insertedId } = await Gato.collection.insertOne({ nome });
    return String(insertedId);
};

beforeEach(async () => {
    await getRifaModel().db.asPromise();
    await semearUtmTags();
    ({ token: admin } = await criarUsuario("Admin"));
    ({ token: comum } = await criarUsuario("Voluntário"));
});

describe("GET /financeiro/movimentacoes: filtros", () => {
    it("exige login e lista vazia responde 200", async () => {
        expect((await request(app).get("/financeiro/movimentacoes")).status).toBe(401);
        const res = await comToken(comum).get("/financeiro/movimentacoes");
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ itens: [], paginacao: { pagina: 1, limite: 25, total: 0, totalPaginas: 0 } });
    });

    it("recusa filtros inválidos com 400 (inclusive chave repetida virando array)", async () => {
        const invalidos = [
            "tipo=OUTRO",
            "tipo=ENTRADA&tipo=SAIDA",
            "status=APROVADO&status=PENDENTE",
            "metodoPagamento=BOLETO",
            "utmSource=a%20b",
            "utmCampaign=X",
            "gatoId=123",
            `nomeDoador=${"a".repeat(101)}`,
            `descricao=${"a".repeat(101)}`,
            "mercadoPagoId=a%24b",
            "gclid=curto",
            "comGclid=talvez",
            `gclid=${GCLID_A}&comGclid=false`,
            "valorMin=1.234",
            "valorMin=-1",
            "valorMin=20&valorMax=10",
            "dataInicio=2026-02-30",
            "dataInicio=10/03/2026",
            "dataInicio=2026-03-10&dataFim=2026-03-01",
            "dataInicio=2020-01-01&dataFim=2025-01-02",
            "criadoInicio=ontem",
            "limite=7",
            "pagina=0",
            "pagina=abc",
            "pagina=2002&limite=25",
            "ordenarPor=nomeDoador",
            "ordem=cima",
        ];
        for (const query of invalidos) {
            const res = await comToken(comum).get(`/financeiro/movimentacoes?${query}`);
            expect(res.status, query).toBe(400);
            expect(typeof res.body.message, query).toBe("string");
        }
        const resumo = await comToken(comum).get("/financeiro/resumo?tipo=ENTRADA&tipo=SAIDA");
        expect(resumo.status).toBe(400);
    });

    it("nomeDoador com caracteres de regex não estoura e busca o texto literal", async () => {
        await Transferencia.create([
            { ...lancamento(), nomeDoador: "Ana .*( teste", dataConfirmacao: new Date() },
            { ...lancamento(), nomeDoador: "Ana Maria", dataConfirmacao: new Date() },
        ]);
        const res = await comToken(comum).get(`/financeiro/movimentacoes?nomeDoador=${encodeURIComponent(".*(")}`);
        expect(res.status).toBe(200);
        expect(res.body.data.itens.map((i: any) => i.nomeDoador)).toEqual(["Ana .*( teste"]);

        const legado = await comToken(comum).get(`/financeiro/transferencias?nomeDoador=${encodeURIComponent("(((")}`);
        expect(legado.status).toBe(404);
    });

    it("filtra por utm (formato, sem catálogo), gclid, comGclid, valor e datas no fuso de Brasília", async () => {
        await Transferencia.create([
            { ...lancamento({ valor: 10 }), utmSource: "CODIGO_ANTIGO", dataConfirmacao: new Date("2026-03-10T02:59:00Z") },
            { ...lancamento({ valor: 20 }), gclid: GCLID_A, dataConfirmacao: new Date("2026-03-10T03:00:00Z") },
            { ...lancamento({ valor: 30 }), dataConfirmacao: new Date("2026-03-11T02:59:59Z") },
            { ...lancamento({ valor: 40 }), dataConfirmacao: new Date("2026-03-11T03:00:00Z") },
        ]);
        const valores = async (query: string) => {
            const res = await comToken(comum).get(`/financeiro/movimentacoes?${query}&ordenarPor=valor&ordem=asc`);
            expect(res.status, query).toBe(200);
            return res.body.data.itens.map((i: any) => i.valor);
        };
        expect(await valores("utmSource=codigo_antigo")).toEqual([10]);
        expect(await valores(`gclid=${GCLID_A}`)).toEqual([20]);
        expect(await valores("comGclid=true")).toEqual([20]);
        expect(await valores("comGclid=false")).toEqual([10, 30, 40]);
        expect(await valores("valorMin=20&valorMax=30.00")).toEqual([20, 30]);
        expect(await valores("dataInicio=2026-03-10&dataFim=2026-03-10")).toEqual([20, 30]);
        expect(await valores("dataFim=2026-03-09")).toEqual([10]);
    });
});

describe("GET /financeiro/movimentacoes: paginação e ordenação", () => {
    it("pagina, ordena e usa _id como desempate", async () => {
        const mesmaData = new Date("2026-01-15T15:00:00Z");
        await Transferencia.create(
            Array.from({ length: 30 }, (_, i) => ({ ...lancamento({ valor: i + 1 }), dataConfirmacao: mesmaData })),
        );

        const p1 = await comToken(comum).get("/financeiro/movimentacoes?limite=10&pagina=1");
        const p2 = await comToken(comum).get("/financeiro/movimentacoes?limite=10&pagina=2");
        const p4 = await comToken(comum).get("/financeiro/movimentacoes?limite=10&pagina=4");
        expect(p1.body.data.paginacao).toEqual({ pagina: 1, limite: 10, total: 30, totalPaginas: 3 });
        expect(p4.status).toBe(200);
        expect(p4.body.data.itens).toEqual([]);

        const ids = [...p1.body.data.itens, ...p2.body.data.itens].map((i: any) => i._id);
        expect(new Set(ids).size).toBe(20);
        const ordenados = [...ids].sort().reverse();
        expect(ids).toEqual(ordenados);

        const porValor = await comToken(comum).get("/financeiro/movimentacoes?ordenarPor=valor&ordem=asc&limite=10");
        expect(porValor.body.data.itens.map((i: any) => i.valor)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

        const item = porValor.body.data.itens[0];
        expect(item).toMatchObject({ tipo: "ENTRADA", status: "APROVADO", metodoPagamento: "PIX", gatoId: null });
        expect(item.__v).toBeUndefined();
        expect(item.dataConfirmacao).toBe("2026-01-15T15:00:00.000Z");
    });
});

describe("GET /financeiro/resumo", () => {
    it("confere entradas, saídas, saldo, ticket, pendentes, cancelados, Google Ads e rankings", async () => {
        await Transferencia.create([
            { ...lancamento({ valor: 100.1 }), utmSource: "INSTAGRAM", utmCampaign: "CAMPANHA_ESPECIFICA", gclid: GCLID_A, dataConfirmacao: new Date() },
            { ...lancamento({ valor: 50.2 }), utmSource: "INSTAGRAM", dataConfirmacao: new Date() },
            { ...lancamento({ valor: 30 }), utmSource: "FACEBOOK", dataConfirmacao: new Date() },
            { ...lancamento({ valor: 19.7 }), dataConfirmacao: new Date() },
            { ...lancamento({ valor: 40, tipo: "SAIDA" }), dataConfirmacao: new Date() },
            { ...lancamento({ valor: 15, status: "PENDENTE" }), dataConfirmacao: new Date() },
            { ...lancamento({ valor: 5, status: "CANCELADO", tipo: "SAIDA" }), dataConfirmacao: new Date() },
        ]);

        const res = await comToken(comum).get("/financeiro/resumo");
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
            entradas: 200,
            saidas: 40,
            saldo: 160,
            quantidade: 5,
            ticketMedio: 50,
            pendentes: { quantidade: 1, valor: 15 },
            cancelados: { quantidade: 1, valor: 5 },
            googleAds: { quantidade: 1, valor: 100.1 },
            porOrigem: [
                { codigo: "INSTAGRAM", quantidade: 2, valor: 150.3 },
                { codigo: "FACEBOOK", quantidade: 1, valor: 30 },
                { codigo: null, quantidade: 1, valor: 19.7 },
            ],
            porCampanha: [
                { codigo: null, quantidade: 3, valor: 99.9 },
                { codigo: "CAMPANHA_ESPECIFICA", quantidade: 1, valor: 100.1 },
            ].sort((a, b) => b.valor - a.valor),
        });
    });

    it("aceita todos os filtros ao mesmo tempo (valores tipados dentro do aggregate)", async () => {
        const gatoId = await criarGato();
        const alvo = {
            ...lancamento({ valor: 25.5 }),
            utmSource: "INSTAGRAM", utmMedium: "PAGO", utmCampaign: "CAMPANHA_ESPECIFICA",
            gatoId: new Types.ObjectId(gatoId), emailDoador: "bia@exemplo.org", descricao: "Ração de março",
            mercadoPagoId: "123456", gclid: GCLID_A, dataConfirmacao: new Date("2026-03-10T15:00:00Z"),
        };
        await Transferencia.create([alvo, { ...alvo, mercadoPagoId: "999", valor: 80 }]);

        const query = new URLSearchParams({
            tipo: "ENTRADA", status: "APROVADO", metodoPagamento: "PIX",
            utmSource: "INSTAGRAM", utmMedium: "PAGO", utmCampaign: "CAMPANHA_ESPECIFICA",
            gatoId, nomeDoador: "bi", emailDoador: "EXEMPLO", descricao: "ração",
            mercadoPagoId: "123456", gclid: GCLID_A, comGclid: "true",
            valorMin: "10", valorMax: "30", dataInicio: "2026-03-01", dataFim: "2026-03-31",
            criadoInicio: "2020-01-01", criadoFim: "2024-12-31",
        });
        const vazio = await comToken(comum).get(`/financeiro/resumo?${query}`);
        expect(vazio.status).toBe(200);
        expect(vazio.body.data.entradas).toBe(0);

        query.delete("criadoInicio");
        query.delete("criadoFim");
        const res = await comToken(comum).get(`/financeiro/resumo?${query}`);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ entradas: 25.5, quantidade: 1, googleAds: { quantidade: 1, valor: 25.5 } });

        const lista = await comToken(comum).get(`/financeiro/movimentacoes?${query}`);
        expect(lista.body.data.itens).toHaveLength(1);
        expect(lista.body.data.itens[0].gatoId).toEqual({ _id: gatoId, nome: "Mingau" });
    });
});

describe("GET /financeiro/permissoes", () => {
    it("diz se o usuário é Admin", async () => {
        expect((await comToken(admin).get("/financeiro/permissoes")).body.data).toEqual({ admin: true });
        expect((await comToken(comum).get("/financeiro/permissoes")).body.data).toEqual({ admin: false });
        expect((await request(app).get("/financeiro/permissoes")).status).toBe(401);
    });
});

describe("sync do Mercado Pago: gclid e idempotência", () => {
    it("grava o gclid uma vez só e o re-sync não apaga gclid nem UTM", async () => {
        const base = pagamentoMP({ status: "PENDENTE", utmSource: "INSTAGRAM", gclid: GCLID_A });
        expect((await interno().sincronizar(base)).status).toBe(201);

        expect((await interno().sincronizar({ ...base, status: "APROVADO", gclid: GCLID_B })).status).toBe(200);
        expect((await interno().sincronizar({ ...base, status: "PENDENTE", utmSource: "", gclid: null })).status).toBe(200);

        const salvas = await Transferencia.find({}).lean();
        expect(salvas).toHaveLength(1);
        expect(salvas[0]).toMatchObject({ gclid: GCLID_A, utmSource: "INSTAGRAM", status: "APROVADO" });
    });

    it("estorno ou chargeback (CANCELADO depois de APROVADO) sai das entradas; PENDENTE atrasado não desfaz", async () => {
        const base = pagamentoMP({ status: "APROVADO", valor: 80, gclid: GCLID_A });
        await interno().sincronizar(base);
        await interno().sincronizar({ ...base, status: "PENDENTE" });
        expect((await Transferencia.findOne({}).lean())!.status).toBe("APROVADO");

        await interno().sincronizar({ ...base, status: "CANCELADO" });
        const t = await Transferencia.findOne({}).lean();
        expect(t).toMatchObject({ status: "CANCELADO", gclid: GCLID_A });

        const resumo = await comToken(comum).get("/financeiro/resumo");
        expect(resumo.body.data).toMatchObject({ entradas: 0, googleAds: { quantidade: 0, valor: 0 } });
    });

    it("sync recusa valor e data que não sejam número e texto (array não passa por Number())", async () => {
        expect((await interno().sincronizar(pagamentoMP({ valor: [5] }))).status).toBe(400);
        expect((await interno().sincronizar(pagamentoMP({ valor: "50" }))).status).toBe(400);
        expect((await interno().sincronizar(pagamentoMP({ dataConfirmacao: ["2026-01-01"] }))).status).toBe(400);
        expect(await Transferencia.countDocuments({})).toBe(0);
    });

    it("respostas do financeiro não vão para cache", async () => {
        const res = await comToken(comum).get("/financeiro/movimentacoes");
        expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("gclid vazio, null ou malformado não cria o campo (e o malformado não impede o registro)", async () => {
        expect((await interno().sincronizar(pagamentoMP({ gclid: "" }))).status).toBe(201);
        expect((await interno().sincronizar(pagamentoMP({ gclid: null }))).status).toBe(201);
        expect((await interno().sincronizar(pagamentoMP({ gclid: "<script>" }))).status).toBe(201);
        expect((await interno().sincronizar(pagamentoMP({ gclid: { $ne: null } }))).status).toBe(201);
        expect(await Transferencia.countDocuments({ gclid: { $exists: true } })).toBe(0);

        const res = await comToken(comum).get("/financeiro/movimentacoes?comGclid=false");
        expect(res.body.data.paginacao.total).toBe(4);
    });

    it("re-sync não sobrescreve descrição e gato editados no painel", async () => {
        const gatoId = await criarGato();
        const base = pagamentoMP({ descricao: "Doação via Mercado Pago" });
        await interno().sincronizar(base);
        const [t] = await Transferencia.find({}).lean();
        expect((await comToken(admin).patch(`/financeiro/${t._id}`, { descricao: "Castração da Mia", gatoId })).status).toBe(200);

        expect((await interno().sincronizar(base)).status).toBe(200);
        const depois = await Transferencia.findById(t._id).lean();
        expect(depois).toMatchObject({ descricao: "Castração da Mia" });
        expect(String(depois!.gatoId)).toBe(gatoId);
    });

    it("duas sincronizações simultâneas do mesmo pagamento não dão 500", async () => {
        await Transferencia.createIndexes();
        const base = pagamentoMP({ gclid: GCLID_A });
        const respostas = await Promise.all([interno().sincronizar(base), interno().sincronizar(base), interno().sincronizar(base)]);
        for (const r of respostas) expect([200, 201]).toContain(r.status);
        expect(await Transferencia.countDocuments({})).toBe(1);
    });

    it("mercadoPagoId como objeto (injeção de operador) dá 400", async () => {
        await interno().sincronizar(pagamentoMP());
        const res = await interno().sincronizar(pagamentoMP({ mercadoPagoId: { $ne: null }, valor: 1 }));
        expect(res.status).toBe(400);
        const [t] = await Transferencia.find({}).lean();
        expect(t.valor).toBe(50);

        expect((await interno().sincronizar(pagamentoMP({ mercadoPagoId: "a b" }))).status).toBe(400);
        expect((await interno().sincronizar([pagamentoMP()])).status).toBe(400);
    });

    it("campos fora da whitelist (_id, createdAt) não são gravados", async () => {
        const _id = new Types.ObjectId();
        const res = await interno().sincronizar(pagamentoMP({ _id: String(_id), createdAt: "2000-01-01T00:00:00Z", outro: "x" }));
        expect(res.status).toBe(201);
        const [t] = await Transferencia.find({}).lean();
        expect(String(t._id)).not.toBe(String(_id));
        expect(new Date(t.createdAt!).getUTCFullYear()).not.toBe(2000);
        expect((t as any).outro).toBeUndefined();
    });
});

describe("lançamentos manuais (Admin)", () => {
    it("Voluntário recebe 403 ao criar, editar, excluir e exportar", async () => {
        const t = await Transferencia.create({ ...lancamento(), dataConfirmacao: new Date() });
        expect((await comToken(comum).post("/financeiro/manual", lancamento())).status).toBe(403);
        expect((await comToken(comum).patch(`/financeiro/${t._id}`, { descricao: "x" })).status).toBe(403);
        expect((await comToken(comum).delete(`/financeiro/${t._id}`)).status).toBe(403);
        expect((await exportar(comum, "campos=valor&limite=10")).status).toBe(403);
        expect(await Transferencia.countDocuments({})).toBe(1);
    });

    it("cria e devolve a movimentação, com 'Anônimo' e data ao meio-dia de Brasília", async () => {
        const gatoId = await criarGato("Nina");
        const res = await comToken(admin).post("/financeiro/manual", lancamento({ nomeDoador: "", gatoId, descricao: "Ração", valor: "12.5" }));
        expect(res.status).toBe(201);
        expect(res.body.data).toMatchObject({
            valor: 12.5, nomeDoador: "Anônimo", descricao: "Ração",
            dataConfirmacao: "2026-03-10T15:00:00.000Z", gatoId: { _id: gatoId, nome: "Nina" },
        });
        expect(res.body.data._id).toMatch(/^[0-9a-f]{24}$/);
    });

    it("recusa mercadoPagoId, gclid, MERCADO_PAGO e valores fora da regra", async () => {
        const recusados = [
            lancamento({ mercadoPagoId: "123" }),
            lancamento({ gclid: GCLID_A }),
            lancamento({ metodoPagamento: "MERCADO_PAGO" }),
            lancamento({ valor: 0 }),
            lancamento({ valor: 10.123 }),
            lancamento({ valor: 10_000_001 }),
            lancamento({ emailDoador: "nao-e-email" }),
            lancamento({ descricao: "x".repeat(501) }),
            lancamento({ nomeDoador: { $gt: "" } }),
            lancamento({ gatoId: "123" }),
            lancamento({ gatoId: new Types.ObjectId().toString() }),
            lancamento({ dataConfirmacao: "2026-02-30" }),
        ];
        for (const corpo of recusados) {
            const res = await comToken(admin).post("/financeiro/manual", corpo);
            expect(res.status, JSON.stringify(corpo).slice(0, 80)).toBe(400);
        }
        expect(await Transferencia.countDocuments({})).toBe(0);
    });

    it("PATCH de lançamento manual funciona (tipo e gato incluídos) e campo desconhecido dá 400", async () => {
        const criado = await comToken(admin).post("/financeiro/manual", lancamento({ emailDoador: "bia@exemplo.org" }));
        const id = criado.body.data._id;

        const res = await comToken(admin).patch(`/financeiro/${id}`, { tipo: "SAIDA", valor: 33.3, emailDoador: "", dataConfirmacao: "2026-04-01" });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ tipo: "SAIDA", valor: 33.3, dataConfirmacao: "2026-04-01T15:00:00.000Z" });
        expect(res.body.data.emailDoador).toBeUndefined();

        expect((await comToken(admin).patch(`/financeiro/${id}`, { gclid: GCLID_A })).status).toBe(400);
        expect((await comToken(admin).patch(`/financeiro/${id}`, { mercadoPagoId: "1" })).status).toBe(400);
        expect((await comToken(admin).patch(`/financeiro/${id}`, { status: ["APROVADO"] })).status).toBe(400);
        expect((await comToken(admin).patch(`/financeiro/${id}`, {})).status).toBe(400);
        expect((await comToken(admin).patch("/financeiro/abc", { descricao: "x" })).status).toBe(400);
        expect((await comToken(admin).patch(`/financeiro/${new Types.ObjectId()}`, { descricao: "x" })).status).toBe(404);
    });

    it("lançamento do Mercado Pago: só descrição e gato mudam; não pode ser excluído", async () => {
        await interno().sincronizar(pagamentoMP());
        const [t] = await Transferencia.find({}).lean();

        const valor = await comToken(admin).patch(`/financeiro/${t._id}`, { valor: 1 });
        expect(valor.status).toBe(409);
        expect(valor.body.message).toBe("Lançamentos do Mercado Pago só permitem editar descrição e gato.");
        expect((await comToken(admin).patch(`/financeiro/${t._id}`, { descricao: "ok", status: "CANCELADO" })).status).toBe(409);
        expect((await comToken(admin).patch(`/financeiro/${t._id}`, { descricao: "Ração" })).status).toBe(200);
        expect((await comToken(admin).patch(`/financeiro/${t._id}`, { descricao: "" })).status).toBe(400);

        const del = await comToken(admin).delete(`/financeiro/${t._id}`);
        expect(del.status).toBe(409);
        expect(del.body.message).toBe("Lançamentos do Mercado Pago não podem ser excluídos: o próximo aviso do Mercado Pago recriaria o lançamento.");
        expect(await Transferencia.countDocuments({})).toBe(1);
    });

    it("DELETE de lançamento manual: 200, depois 404; id inválido 400", async () => {
        const criado = await comToken(admin).post("/financeiro/manual", lancamento());
        const id = criado.body.data._id;
        expect((await comToken(admin).delete(`/financeiro/${id}`)).status).toBe(200);
        expect((await comToken(admin).delete(`/financeiro/${id}`)).status).toBe(404);
        expect((await comToken(admin).delete("/financeiro/nao-e-id")).status).toBe(400);
    });
});

describe("GET /financeiro/exportar.xlsx", () => {
    it("baixa o .xlsx com as colunas escolhidas, o limite e fórmulas neutralizadas", async () => {
        await Transferencia.create([
            { ...lancamento({ valor: 10 }), nomeDoador: '=HYPERLINK("http://mal.example","clique")', dataConfirmacao: new Date("2026-03-10T15:00:00Z") },
            { ...lancamento({ valor: 20 }), nomeDoador: "Carla", gclid: GCLID_A, dataConfirmacao: new Date("2026-03-09T15:00:00Z") },
            { ...lancamento({ valor: 30 }), nomeDoador: "Duda", dataConfirmacao: new Date("2026-03-08T15:00:00Z") },
        ]);

        const res = await exportar(admin, "campos=dataConfirmacao,nomeDoador,valor,gclid&limite=2&tipo=ENTRADA");
        expect(res.status).toBe(200);
        expect(res.headers["content-type"]).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        expect(res.headers["content-disposition"]).toMatch(/^attachment; filename="financeiro-\d{4}-\d{2}-\d{2}\.xlsx"$/);
        expect(res.headers["cache-control"]).toBe("no-store");

        const workbook = await lerPlanilha(res.body);
        const aba = workbook.getWorksheet("Movimentações")!;
        expect(aba.rowCount).toBe(3);
        expect(aba.getRow(1).values).toEqual([undefined, "Data", "Nome / favorecido", "Valor", "gclid (Google Ads)"]);

        const primeira = aba.getRow(2);
        expect(primeira.getCell(2).value).toBe(`'=HYPERLINK("http://mal.example","clique")`);
        expect(primeira.getCell(2).formula).toBeUndefined();
        expect(primeira.getCell(3).value).toBe(10);
        expect(primeira.getCell(3).numFmt).toBe('"R$" #,##0.00');
        // 15:00Z = meio-dia em Brasília
        expect((primeira.getCell(1).value as Date).toISOString()).toBe("2026-03-10T12:00:00.000Z");
        expect(aba.getRow(3).getCell(4).value).toBe(GCLID_A);

        const filtros = workbook.getWorksheet("Filtros")!;
        const textos = filtros.getSheetValues().flat().filter((v) => typeof v === "string");
        expect(textos).toContain("Tipo");
        expect(textos).toContain("ENTRADA");

        const pagina2 = await exportar(admin, "campos=valor&limite=2&pagina=2");
        const aba2 = (await lerPlanilha(pagina2.body)).getWorksheet("Movimentações")!;
        expect(aba2.rowCount).toBe(2);
        expect(aba2.getRow(2).getCell(1).value).toBe(30);
    });

    it("valida colunas e limite", async () => {
        expect((await exportar(admin, "campos=valor,senha&limite=10")).status).toBe(400);
        expect((await exportar(admin, "campos=&limite=10")).status).toBe(400);
        expect((await exportar(admin, "campos=valor")).status).toBe(400);
        expect((await exportar(admin, "campos=valor&limite=10001")).status).toBe(400);
        expect((await exportar(admin, "campos=valor&limite=10&tipo=X")).status).toBe(400);
    });

    it("textoSeguroPlanilha neutraliza fórmula, tira controle e corta no limite", () => {
        expect(textoSeguroPlanilha("=1+1")).toBe("'=1+1");
        expect(textoSeguroPlanilha("+55")).toBe("'+55");
        expect(textoSeguroPlanilha("-1")).toBe("'-1");
        expect(textoSeguroPlanilha("@SOMA")).toBe("'@SOMA");
        expect(textoSeguroPlanilha("\t=1")).toBe("'\t=1");
        expect(textoSeguroPlanilha("a\u0000b\u0007c")).toBe("abc");
        expect(textoSeguroPlanilha(null)).toBe("");
        expect(textoSeguroPlanilha("x".repeat(40_000))).toHaveLength(32_767);
    });
});

describe("rotas antigas", () => {
    it("interno/transferencias?agregar=total continua com o mesmo contrato e lista vazia continua 404", async () => {
        expect((await comToken(comum).get("/financeiro/transferencias")).status).toBe(404);

        await interno().sincronizar(pagamentoMP({ valor: 30 }));
        await interno().sincronizar(pagamentoMP({ valor: 20.25 }));
        await interno().sincronizar(pagamentoMP({ utmCampaign: "RIFA_SOLIDARIA", valor: 100 }));

        const agora = new Date(Date.now() - 3 * 3600_000);
        const total = await interno().listar(
            `categoria=DOACAO&status=APROVADO&metodoPagamento=MERCADO_PAGO&mes=${agora.getUTCMonth() + 1}&ano=${agora.getUTCFullYear()}&agregar=total`,
        );
        expect(total.status).toBe(200);
        expect(total.body).toEqual({ message: "Total das transferências:", data: { total: 50.25 } });

        const lista = await interno().listar("utmSource=ORKUT");
        expect(lista.status).toBe(200);
        expect(lista.body.data).toHaveLength(3);
    });
});
