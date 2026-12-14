import mongoose, { Schema, model, Model, Document } from "mongoose";
import * as FinanceTypes from "../types/transferencias.types.js";

export interface ITransferencia extends Document {

    valor: number;
    tipo: FinanceTypes.TipoMovimentacaoType;
    metodoPagamento: FinanceTypes.MetodoPagamentoType;
    status: FinanceTypes.StatusFinanceiroType;
    utmSource?: FinanceTypes.UtmSourceType;
    utmMedium?: FinanceTypes.UtmMediumType;
    utmCampaign?: FinanceTypes.UtmCampaignType;
    gatoId?: mongoose.Types.ObjectId;
    nomeDoador: string;
    emailDoador?: string;
    descricao?: string;
    mercadoPagoId?: string;
    /** Clique do Google Ads que trouxe a doação. Gravado uma vez só, pelo sync. */
    gclid?: string;
    dataConfirmacao: Date;
    createdAt?: Date;
    updatedAt?: Date;

}

const TransferenciaSchema: Schema<ITransferencia> = new mongoose.Schema({

    valor : {
        type: Number,
        required: true
    },

    tipo : { type: String, enum: FinanceTypes.TIPOMOVIMENTACAOTYPE, required: true},
    metodoPagamento : { type: String, enum: FinanceTypes.METODOPAGAMENTOTYPE, required: true},
    status: { type: String, enum: FinanceTypes.STATUSFINANCEIROTYPE, required: true },

    // Sem enum: as tags válidas ficam na coleção `utmtags` e são conferidas
    // na aplicação (utils/financeirovalidar.ts).
    utmSource: { type: String, required: false },
    utmMedium: { type: String, required: false },
    utmCampaign: { type: String, required: false },

    // Vínculo opcional com um gato do abrigo
    gatoId: { type: Schema.Types.ObjectId, ref: 'Gato', required: false },
  
    nomeDoador: { type: String, required: true, default: 'Anônimo' },
    emailDoador: { type: String, required: false },
    descricao: { type: String, required: false },
  
    // Controle do Gateway de Pagamento
    mercadoPagoId: { type: String, required: false, unique: true, sparse: true }, 
    // Atribuição do Google Ads (validado por GCLID_REGEX antes do save)
    gclid: { type: String, required: false, trim: true, maxlength: 500 },
    dataConfirmacao: { type: Date, required: true }

}, { timestamps: true });

// Listagem paginada do financeiro (ordem padrão) e filtro exato por gclid.
TransferenciaSchema.index({ dataConfirmacao: -1, _id: -1 });
TransferenciaSchema.index({ gclid: 1 }, { sparse: true });

const Transferencia : Model<ITransferencia> = model("Transferencia", TransferenciaSchema);
export default Transferencia;