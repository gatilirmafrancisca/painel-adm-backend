import Transferencia, {ITransferencia} from "../models/Transferencia.js"
import ResponseType from "../types/response.type.js";
import { Types, Document } from "mongoose";
import { Request } from "express";
import {
    validarParametros,
    montarFiltrosTransferencia,
    validatePatchParams,
    prepararDadosTransferencia,
    type OpcoesValidacao,
} from "../utils/financeirovalidar.js";
import { montarFiltrosFinanceiro, montarOrdenacao, montarPaginacao } from "../utils/financeiroFiltros.js";
import { ConflictError, InvalidIdError, MissingParamsError, NotFoundError } from "../utils/errors.js";
import Gato from "../models/Gato.js";
import User from "../models/User.js";

/** Listagem antiga (/transferencias e /interno/transferencias): nunca mais que isso de uma vez. */
const LIMITE_LISTAGEM_ANTIGA = 500;

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;

export const MENSAGEM_EXCLUSAO_MP = "Lançamentos do Mercado Pago não podem ser excluídos: o próximo aviso do Mercado Pago recriaria o lançamento.";

/** Campos devolvidos para a tela (sem __v). */
export const PROJECAO_MOVIMENTACAO = "-__v";

const arredondar = (valor: number) => Math.round((valor ?? 0) * 100) / 100;

/** Só o nome do erro vai para o log: a mensagem do Mongoose pode trazer valores (gclid, e-mail). */
const registrarFalha = (onde: string, error: any) => {
    console.error(`[financeiro] ${onde} falhou:`, error?.name ?? "Error");
};

const paraIso = (data: unknown) => (data ? new Date(data as any).toISOString() : undefined);

/** Formato de uma linha do financeiro para a tela (contrato Movimentacao). */
export const serializarMovimentacao = (doc: any) => {
    const gato = doc.gatoId && typeof doc.gatoId === "object" && "nome" in doc.gatoId
        ? { _id: String(doc.gatoId._id), nome: String(doc.gatoId.nome) }
        : null;
    return {
        _id: String(doc._id),
        valor: doc.valor,
        tipo: doc.tipo,
        metodoPagamento: doc.metodoPagamento,
        status: doc.status,
        ...(doc.utmSource ? { utmSource: doc.utmSource } : {}),
        ...(doc.utmMedium ? { utmMedium: doc.utmMedium } : {}),
        ...(doc.utmCampaign ? { utmCampaign: doc.utmCampaign } : {}),
        ...(doc.gclid ? { gclid: doc.gclid } : {}),
        gatoId: gato,
        nomeDoador: doc.nomeDoador,
        ...(doc.emailDoador ? { emailDoador: doc.emailDoador } : {}),
        ...(doc.descricao ? { descricao: doc.descricao } : {}),
        ...(doc.mercadoPagoId ? { mercadoPagoId: doc.mercadoPagoId } : {}),
        dataConfirmacao: paraIso(doc.dataConfirmacao),
        createdAt: paraIso(doc.createdAt),
        updatedAt: paraIso(doc.updatedAt),
    };
};

export type Movimentacao = ReturnType<typeof serializarMovimentacao>;

const buscarMovimentacao = async (id: Types.ObjectId | string): Promise<Movimentacao> => {
    const doc = await Transferencia.findById(id).select(PROJECAO_MOVIMENTACAO).populate("gatoId", "nome").lean();
    return serializarMovimentacao(doc);
};

const validarId = (id: unknown): string => {
    if (typeof id !== "string" || !OBJECT_ID_REGEX.test(id)) {
        throw new InvalidIdError("ID de lançamento inválido.");
    }
    return id;
};

const garantirGato = async (gatoId: Types.ObjectId) => {
    if (!(await Gato.exists({ _id: gatoId }))) {
        throw new MissingParamsError("Gato não encontrado.");
    }
};

/**
 * Re-sync de um pagamento que já está no financeiro:
 * - APROVADO só é "grudado" contra um aviso atrasado de PENDENTE. Um CANCELADO
 *   depois de aprovado é estorno ou chargeback (o Mercado Pago não reprova um
 *   pagamento já aprovado) e precisa sair das entradas;
 * - descrição e gato editados no painel não são sobrescritos;
 * - gclid é gravado uma vez só e nunca removido.
 * Nenhuma chave chega como undefined, então o save nunca vira $unset.
 */
const atualizarSincronizada = async (existente: ITransferencia & Document, dados: Record<string, any>): Promise<ResponseType> => {
    const atualizacao = { ...dados };

    if (existente.status === "APROVADO" && atualizacao.status === "PENDENTE") {
        atualizacao.status = existente.status;
    }
    if (existente.descricao) delete atualizacao.descricao;
    if (existente.gatoId) delete atualizacao.gatoId;
    if (existente.gclid) {
        if (atualizacao.gclid && atualizacao.gclid !== existente.gclid) {
            console.warn("[financeiro] gclid diferente do já gravado; mantido o primeiro.", { id: String(existente._id) });
        }
        delete atualizacao.gclid;
    }

    Object.assign(existente, atualizacao);
    await existente.save();

    console.log("[financeiro] transferência sincronizada:", {
        id: String(existente._id),
        mercadoPagoId: existente.mercadoPagoId ?? "N/A",
        status: existente.status,
        gclid: Boolean(existente.gclid),
    });

    return { status: 200, message: "Transferência já cadastrada e atualizada.", data: { id: existente._id } };
};

/**
 * Grava um lançamento. origem "sync" (backend do Mercado Pago) aceita
 * mercadoPagoId e gclid e é idempotente pelo mercadoPagoId; origem "manual"
 * (painel, Admin) recusa esses dois campos e devolve a Movimentacao criada.
 */
export const criarTransferenciaService = async (data: unknown, req: Request, opcoes: OpcoesValidacao = {}) : Promise<ResponseType> => {

    try {
        const sync = opcoes.origem === "sync";
        const dados = prepararDadosTransferencia(data, opcoes);
        await validarParametros(dados as ITransferencia, opcoes);
        if (!sync && dados.gatoId) await garantirGato(dados.gatoId);

        const mercadoPagoId: string | undefined = dados.mercadoPagoId;
        if (mercadoPagoId) {
            const existente = await Transferencia.findOne({ mercadoPagoId });
            if (existente) return await atualizarSincronizada(existente, dados);
        }

        let nova: ITransferencia & Document;
        try {
            nova = await Transferencia.create(dados);
        } catch (error: any) {
            // Duas sincronizações do mesmo pagamento ao mesmo tempo: a segunda vira atualização.
            if (error?.code === 11000 && mercadoPagoId) {
                const existente = await Transferencia.findOne({ mercadoPagoId });
                if (existente) return await atualizarSincronizada(existente, dados);
            }
            throw error;
        }

        console.log("[financeiro] transferência salva com sucesso:", {
            id: String(nova._id),
            mercadoPagoId: nova.mercadoPagoId ?? "N/A",
            status: nova.status,
            gclid: Boolean(nova.gclid),
        });

        if (sync) {
            return { status: 201, message: "Transferência cadastrada.", data: { id: nova._id } };
        }
        return { status: 201, message: "Lançamento cadastrado.", data: await buscarMovimentacao(nova._id) };

    } catch (error: any) {

        registrarFalha("criarTransferenciaService", error);
        throw error;
    }

}

/** Rotas antigas: construtor de filtros antigo (UTM desconhecida é ignorada), no máximo 500 itens. */
export const listarTransferenciaService = async (req: any) : Promise<ResponseType> => {
    try {

        const { query } = req;
        const filters = await montarFiltrosTransferencia(query);

        // ?agregar=total devolve só a soma dos valores filtrados, sem a lista
        if (query?.agregar === "total") {
            const [resultado] = await Transferencia.aggregate<{ total: number }>([
                { $match: filters },
                { $group: { _id: null, total: { $sum: "$valor" } } },
            ]);

            const total = arredondar(resultado?.total ?? 0);
            return { status: 200, message: "Total das transferências:", data: { total } };
        }

        const transferencias = await Transferencia.find(filters)
            .sort({ dataConfirmacao: -1, _id: -1 })
            .limit(LIMITE_LISTAGEM_ANTIGA);

        if (transferencias.length === 0) {

           return { status: 404, message: "Nenhuma transferência encontrada." };
        }

        return { status: 200, message: "Transferências:", data: transferencias };

    } catch (error: any) {

        registrarFalha("listarTransferenciaService", error);
        throw error;

    }
}

/** Tabela do financeiro: filtros estritos, paginação no servidor. Lista vazia é 200. */
export const listarMovimentacoesService = async (query: Record<string, unknown>): Promise<ResponseType> => {
    const { filtro } = montarFiltrosFinanceiro(query);
    const { sort } = montarOrdenacao(query);
    const { pagina, limite, skip } = montarPaginacao(query);

    const [docs, total] = await Promise.all([
        Transferencia.find(filtro)
            .select(PROJECAO_MOVIMENTACAO)
            .populate("gatoId", "nome")
            .sort(sort)
            .skip(skip)
            .limit(limite)
            .lean(),
        Transferencia.countDocuments(filtro),
    ]);

    return {
        status: 200,
        message: "Movimentações.",
        data: {
            itens: docs.map(serializarMovimentacao),
            paginacao: { pagina, limite, total, totalPaginas: Math.ceil(total / limite) },
        },
    };
};

interface Grupo { _id: any; quantidade: number; valor: number }

const ENTRADA_APROVADA = { tipo: "ENTRADA", status: "APROVADO" } as const;
const TOP_ORIGENS = 6;

const agruparPor = (campo: string) => [
    { $match: ENTRADA_APROVADA },
    { $group: { _id: `$${campo}`, quantidade: { $sum: 1 }, valor: { $sum: "$valor" } } },
    { $sort: { valor: -1 as const, _id: 1 as const } },
    { $limit: TOP_ORIGENS },
];

const paraRanking = (grupos: Grupo[] = []) => grupos.map((g) => ({
    codigo: typeof g._id === "string" && g._id ? g._id : null,
    quantidade: g.quantidade,
    valor: arredondar(g.valor),
}));

/**
 * KPIs do financeiro com os mesmos filtros da tabela, num único aggregate.
 * pendentes e cancelados somam entradas e saídas (valor sempre positivo).
 */
export const resumoFinanceiroService = async (query: Record<string, unknown>): Promise<ResponseType> => {
    const { filtro } = montarFiltrosFinanceiro(query);

    const [resultado] = await Transferencia.aggregate<{
        porTipoStatus: Grupo[];
        googleAds: Grupo[];
        porOrigem: Grupo[];
        porCampanha: Grupo[];
    }>([
        { $match: filtro },
        {
            $facet: {
                porTipoStatus: [
                    { $group: { _id: { tipo: "$tipo", status: "$status" }, quantidade: { $sum: 1 }, valor: { $sum: "$valor" } } },
                ],
                googleAds: [
                    { $match: { ...ENTRADA_APROVADA, gclid: { $type: "string" } } },
                    { $group: { _id: null, quantidade: { $sum: 1 }, valor: { $sum: "$valor" } } },
                ],
                porOrigem: agruparPor("utmSource"),
                porCampanha: agruparPor("utmCampaign"),
            },
        },
    ]);

    const grupos = resultado?.porTipoStatus ?? [];
    const somar = (condicao: (id: { tipo: string; status: string }) => boolean) => grupos
        .filter((g) => condicao(g._id))
        .reduce((acc, g) => ({ quantidade: acc.quantidade + g.quantidade, valor: acc.valor + g.valor }), { quantidade: 0, valor: 0 });

    const entradas = somar((id) => id.tipo === "ENTRADA" && id.status === "APROVADO");
    const saidas = somar((id) => id.tipo === "SAIDA" && id.status === "APROVADO");
    const pendentes = somar((id) => id.status === "PENDENTE");
    const cancelados = somar((id) => id.status === "CANCELADO");
    const google = resultado?.googleAds?.[0];

    return {
        status: 200,
        message: "Resumo do financeiro.",
        data: {
            entradas: arredondar(entradas.valor),
            saidas: arredondar(saidas.valor),
            saldo: arredondar(entradas.valor - saidas.valor),
            quantidade: entradas.quantidade + saidas.quantidade,
            ticketMedio: entradas.quantidade ? arredondar(entradas.valor / entradas.quantidade) : 0,
            pendentes: { quantidade: pendentes.quantidade, valor: arredondar(pendentes.valor) },
            cancelados: { quantidade: cancelados.quantidade, valor: arredondar(cancelados.valor) },
            googleAds: { quantidade: google?.quantidade ?? 0, valor: arredondar(google?.valor ?? 0) },
            porOrigem: paraRanking(resultado?.porOrigem),
            porCampanha: paraRanking(resultado?.porCampanha),
        },
    };
};

/** O que o usuário logado pode fazer na tela (calculado no servidor). */
export const permissoesFinanceiroService = async (userId: string | undefined): Promise<ResponseType> => {
    const usuario = userId && OBJECT_ID_REGEX.test(userId)
        ? await User.findById(userId).select("utype").lean()
        : null;
    return { status: 200, message: "Permissões.", data: { admin: usuario?.utype === "Admin" } };
};

export const patchTransferenciaService = async (id: string, data: unknown, req: Request) : Promise<ResponseType> => {
    try {

        const transferencia = await Transferencia.findById(validarId(id));

        if (!transferencia) {
            throw new NotFoundError("Lançamento não encontrado.");
        }

        const validData = await validatePatchParams(data, { mercadoPago: Boolean(transferencia.mercadoPagoId) });
        if (validData.gatoId) await garantirGato(validData.gatoId);

        for (const [campo, valor] of Object.entries(validData)) {
            transferencia.set(campo, valor);
        }
        await transferencia.save();

        return { status: 200, message: "Lançamento atualizado.", data: await buscarMovimentacao(transferencia._id) };

    } catch (error: any) {

        registrarFalha("patchTransferenciaService", error);
        throw error;

    }
}

export const deletarTransferenciaService = async(id: string) : Promise<ResponseType> => {
    try {
        const transferencia = await Transferencia.findById(validarId(id));

        if (!transferencia) {
            throw new NotFoundError("Lançamento não encontrado.");
        }

        if (transferencia.mercadoPagoId) {
            throw new ConflictError(MENSAGEM_EXCLUSAO_MP);
        }

        await transferencia.deleteOne();

        return { status: 200, message: "Lançamento excluído.", data: { id: String(transferencia._id) } };

    } catch (error: any) {
        registrarFalha("deletarTransferenciaService", error);
        throw error;
    }
}
