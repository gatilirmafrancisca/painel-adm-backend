import { Request, Response, NextFunction } from "express";
import * as financeiroService from "../services/financeiro.service.js"
import { CONTENT_TYPE_XLSX, exportarFinanceiroXlsxService } from "../services/financeiroExportacao.service.js";
import type ResponseType from "../types/response.type.js";

// Respostas do financeiro carregam dados de doadores: nunca vão para cache.
const responder = (res: Response, r: ResponseType) => res.set("Cache-Control", "no-store").status(r.status).json({ message: r.message, data: r.data });

export const criarTransferencia = async(req: Request, res: Response, next: NextFunction) => {

    try {
        
        if(!req.user) {
            return res.status(401).json( {message: "Unathorized."} );
        }

        // Lançamento manual (Admin): nunca grava mercadoPagoId nem gclid.
        const resposta = await financeiroService.criarTransferenciaService(req.body, req, { origem: "manual" });
        return responder(res, resposta);
    }
    catch (error) {

        next(error);
        
    }
}

export const sincronizarMercadoPago = async(req: Request, res: Response, next: NextFunction) => {
    try {
        // Pagamento já feito no Mercado Pago: nem a UTM nem um gclid malformado impedem o registro.
        const resposta = await financeiroService.criarTransferenciaService(req.body, req, {
            origem: "sync",
            tolerarUtmDesconhecida: true,
            tolerarGclidInvalido: true,
        });
        return responder(res, resposta);
    } catch (error) {
        next(error);
    }
};

export const listarTransferencias = async(req: Request, res: Response, next: NextFunction) => {
    
    try {

        const resposta = await financeiroService.listarTransferenciaService({query: req.query});
        return responder(res, resposta);

    } catch (error) {

        next(error);
    }
}

export const listarMovimentacoes = async (req: Request, res: Response, next: NextFunction) => {
    try {
        responder(res, await financeiroService.listarMovimentacoesService(req.query as Record<string, unknown>));
    } catch (error) { next(error); }
};

export const resumoFinanceiro = async (req: Request, res: Response, next: NextFunction) => {
    try {
        responder(res, await financeiroService.resumoFinanceiroService(req.query as Record<string, unknown>));
    } catch (error) { next(error); }
};

export const permissoesFinanceiro = async (req: Request, res: Response, next: NextFunction) => {
    try {
        responder(res, await financeiroService.permissoesFinanceiroService(req.user?.id));
    } catch (error) { next(error); }
};

export const exportarXlsx = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const { buffer, nomeArquivo } = await exportarFinanceiroXlsxService(req.query as Record<string, unknown>, req.user?.id);
        res.setHeader("Content-Type", CONTENT_TYPE_XLSX);
        res.setHeader("Content-Disposition", `attachment; filename="${nomeArquivo}"`);
        // Dados pessoais: nunca em cache.
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).send(buffer);
    } catch (error) { next(error); }
};

export const patchTransferencia = async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
        if (!req.user) {
            return res.status(401).json({ message: "Unathorized." });
        }

        const { id } = req.params;
        const resposta = await financeiroService.patchTransferenciaService(id, req.body, req);
        return responder(res, resposta);

    } catch (error) {

        next(error);

    }
};

export const deletarTransferencia = async (req: Request<{ id: string }>, res: Response, next: NextFunction) => {
    try {
        if (!req.user) {
            return res.status(401).json({ message: "Unathorized." });
        }

        const { id } = req.params;
        const resposta = await financeiroService.deletarTransferenciaService(id);
        return responder(res, resposta);
    } catch (error) {
        next(error);
    }
};
