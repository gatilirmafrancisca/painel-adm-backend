import { Router, type Request } from 'express';
import { rateLimit } from "express-rate-limit";
import verifyJWT from '../middlewares/jwt.token.middleware.js';
import requireAdmin from '../middlewares/requireAdmin.middleware.js';
import internalSecret from '../middlewares/internalSecret.middleware.js';
import * as financeiroController from "../controllers/financeiro.controller.js"

/**
 * Exportação pesada (até 10 000 linhas): 10 por usuário a cada 15 minutos.
 * Fica depois do requireAdmin, então o 403 de um Voluntário não gasta a cota.
 */
export const criarLimiteExportacao = () => rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => `usuario:${req.user?.id ?? "anonimo"}`,
    message: { message: "Muitas exportações seguidas. Aguarde 15 minutos e tente de novo." },
});

const router = Router();

router.post("/interno/mercadopago", internalSecret, financeiroController.sincronizarMercadoPago);
router.get("/interno/transferencias", internalSecret, financeiroController.listarTransferencias);
router.get("/transferencias", verifyJWT, financeiroController.listarTransferencias);

// Tela Financeiro: leitura para qualquer usuário logado; exportar e editar só Admin.
router.get("/movimentacoes", verifyJWT, financeiroController.listarMovimentacoes);
router.get("/resumo", verifyJWT, financeiroController.resumoFinanceiro);
router.get("/permissoes", verifyJWT, financeiroController.permissoesFinanceiro);
router.get("/exportar.xlsx", verifyJWT, requireAdmin, criarLimiteExportacao(), financeiroController.exportarXlsx);

router.post("/manual", verifyJWT, requireAdmin, financeiroController.criarTransferencia);
router.patch("/:id", verifyJWT, requireAdmin, financeiroController.patchTransferencia);
router.delete("/:id", verifyJWT, requireAdmin, financeiroController.deletarTransferencia);

export default router;
