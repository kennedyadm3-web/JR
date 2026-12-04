export enum MaintenanceStatus {
  PENDING = 'pending',
  PARTIAL = 'partial',
  PRE_COMPLETED = 'pre_completed',
  COMPLETED = 'completed'
}

export enum ServiceCallStatus {
  OPEN = 'open',
  IN_PROGRESS = 'in_progress',
  RESOLVED = 'resolved',
  CANCELLED = 'cancelled'
}

export enum ServiceCallPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high'
}

export interface Attachment {
  id: string;
  url: string; // Base64 string or external URL
  name: string;
  type?: 'image' | 'pdf' | 'link';
}

export interface ServiceCallComment {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  content: string;
  createdAt: any;
}

export interface ServiceCall {
  id: string;
  clientId: string;
  addressId: string;
  maintenanceRecordId?: string; // Optional link to origin maintenance
  description: string;
  status: ServiceCallStatus;
  priority: ServiceCallPriority;
  createdAt: any;
  resolvedAt?: any;
  resolvedBy?: string;
  resolutionNotes?: string;
  attachmentUrl?: string; // Legacy
  attachmentUrl1?: string;
  attachmentUrl2?: string;
  attachmentUrl3?: string;
  attachmentUrl4?: string;
  linkUrl?: string;
  attachments?: Attachment[];
  forecastDate?: string;
  comments?: ServiceCallComment[];
  isWorkshop?: boolean; // Indica se o equipamento/máquina se encontra na oficina da empresa
  linkedServiceOrderId?: string; // ID da O.S. vinculada que originou este chamado de oficina
  linkedOsNumber?: string; // Número da O.S. vinculada (para identificação rápida)
  // Denormalized for reports
  clientName?: string;
  addressLabel?: string;
}

export interface PublicServiceCallUpdate {
  authorName: string;
  content: string;
  createdAtIso: string;
}

export interface PublicServiceCallItem {
  id: string;
  clientName: string;
  addressLabel: string;
  routeName: string;
  routeNumber: string;
  description: string;
  status: ServiceCallStatus;
  priority: ServiceCallPriority;
  isWorkshop?: boolean;
  linkedOsNumber?: string;
  createdAtIso: string;
  forecastDate?: string;
  resolvedAtIso?: string;
  resolutionNotes?: string;
  commentsCount: number;
  recentUpdates?: PublicServiceCallUpdate[];
}

export interface PublicCallsShareBoard {
  token: string;
  enabled: boolean;
  title: string;
  updatedAt?: any;
  updatedAtIso?: string;
  updatedByName?: string;
  totalCalls: number;
  openCount: number;
  inProgressCount: number;
  resolvedCount: number;
  cancelledCount: number;
  highPriorityCount: number;
  workshopCount: number;
  items: PublicServiceCallItem[];
}

export enum UserRole {
  ADMIN = 'admin',
  ASSISTANT = 'assistant',
  MANAGER = 'manager',
  SUPPORT = 'support',
  TECHNICIAN = 'technician'
}

export enum RouteType {
  VARIABLE = 'variable',
  FIXED = 'fixed',
  TEMPORARY = 'temporary'
}

export interface RouteConfiguration {
  id: string;
  routeNumber?: string;
  routeName: string;
  type: RouteType;
  technician1?: string;
  technician2?: string;
  updatedAt: any;
}

export interface NotificationPreferences {
  notifyNewCall: boolean;
  notifyNewComment: boolean;
  notifyCallResolved: boolean;
  notifyTaskAssigned?: boolean;
  notifyTaskComment?: boolean;
  notifyTaskAttachment?: boolean;
  notifyOSAttended?: boolean;
  notifyShowPopups?: boolean;
  notifySoundEnabled?: boolean;
  notificationSoundVolume?: number;
}

export interface NotificationItem {
  id: string;
  userId: string;
  title: string;
  content: string;
  type: 'new_call' | 'new_comment' | 'call_resolved' | 'task_assigned' | 'task_comment' | 'task_attachment' | 'tech_start' | 'tech_finish' | 'os_attended' | 'tech_os_attended';
  callId?: string;
  taskId?: string;
  recordId?: string;
  read: boolean;
  createdAt: any;
}

export interface UserProfile {
  uid: string;
  email: string;
  name: string;
  role: UserRole;
  clientId?: string; // Only for managers
  createdAt: any;
  phone?: string;
  avatarUrl?: string;
  notificationPreferences?: NotificationPreferences;
  lastLogin?: any;
  lastActive?: any;
  isApproved?: boolean;
  approvedBy?: string;
  approvedAt?: any;
  status?: string;
}
export interface Client {
  id: string;
  name: string;
  fullName?: string;
  billingCycleInfo?: string;
  billingDay?: number;
  createdAt?: any;
  status?: 'active' | 'inactive';
  deletedAt?: any;
  cnpj?: string;
  phone?: string;
  stateRegistration?: string;
  cityRegistration?: string;
  fullAddress?: string;
  contractNumber?: string;
  processNumber?: string;
  pricePerMachine?: number;
  pricePerCorrective?: number;
  contractCycle?: number;
  preventiveChecklist?: string[];
  serviceCompany?: 'lefrio' | 'alclima';
  cycleMonth?: string;
  cycleStartDate?: string;
  cycleEndDate?: string;
  cyclePeriod?: 'monthly' | 'bimonthly' | 'quarterly' | 'custom';
  cycleRefFormat?: 'number_only' | 'full_period' | 'number_month' | 'period_only';
  billingMonth?: string; // Mês da cobrança / competência cobrada na folha de atendimento (ex: "2026-09" exibido como "SET/2026")
  sharepointFolderLink?: string;
  sharepointFolderId?: string;
  email?: string;
}

export interface Address {
  id: string;
  clientId: string;
  street: string;
  route: string;
  totalMachines: number;
  clientName?: string; // Denormalized for easier search
  coordinates?: string;
  createdAt?: any;
  name?: string;
  number?: string;
  complement?: string;
  neighborhood?: string;
  city?: string;
  state?: string;
  cep?: string;
  status?: 'active' | 'inactive';
  active?: boolean;
  isInactive?: boolean;
  deactivatedAt?: string;
  deactivatedReason?: string;
  deactivatedBy?: string;
  reactivatedAt?: string;
  notes?: string;
}

export interface Equipment {
  id: string; // Auto-generated string ID: e.g. "0001", "0002", etc.
  addressId: string;
  name: string;
  sector: string;
  patrimony: string;
  label: string; // Column order / priority label on tablet
  brand?: string;
  btus?: string;
  createdAt?: any;
  addedByTech?: boolean;
  isPendingApproval?: boolean;
  status?: 'active' | 'deactivated';
  active?: boolean;
  isDeactivated?: boolean;
  deactivatedAt?: string;
  deactivatedReason?: string;
  deactivatedBy?: string;
  deactivatedFromRecordId?: string;
  deactivatedAddressName?: string;
  deactivatedClientName?: string;
  reactivatedAt?: string;
}

export interface MaintenanceRecord {
  id: string;
  month: string; // YYYY-MM
  addressId: string; // Will be set to 'TEMPORARY' for temp routes
  scheduledWeek: number; // 1, 2, 3, 4, 5
  technician1?: string;
  technician2?: string;
  executionDate?: string;
  executedQuantity?: number;
  attachmentUrl?: string; // Legacy
  attachments?: Attachment[];
  status: MaintenanceStatus;
  routeStatus?: MaintenanceStatus;
  isPriority?: boolean; // Marcado manualmente na sincronização quando o endereço não teve manutenção concluída no mês anterior (incluindo nunca realizados)
  prioritySyncedAt?: string;
  notes?: string;
  plannedDate?: string;
  plannedDates?: string[];
  returnDate?: string;
  routeNotes?: string;
  routeColor?: string;
  routeEstimatedCost?: number;
  routeActualCost?: number;
  routeServiceOrdersCount?: number;
  routeServicesValue?: number;
  routeAttachmentUrl?: string; // Legacy
  routeAttachments?: Attachment[];
  routePreventiveCount?: number;
  itineraryOrder?: number;
  routeMap1Url?: string;
  routeMap2Url?: string;
  isTemporaryRoute?: boolean;
  temporaryRouteName?: string;
  temporaryClient?: string;
  temporaryStreet?: string;
  temporaryMachines?: number;
  routeCostItems?: RouteCostItem[];
  assignedRoute?: string;
  originalRoute?: string; // Rota original de cadastro quando o endereço é alocado em rota temporária
  routeCardId?: string;
  checklist?: EquipmentChecklistItem[];
  otherPhotos?: string[]; // Até 4 fotos gerais de aspectos do cliente (ex: paredes, fiação, telhado)
  techSignature?: string;
  clientSignature?: string;
  clientSignatureDate?: string; // Data e hora exata em que o cliente assinou a planilha
  completionDate?: string; // Data e hora exata em que a planilha foi finalizada pelo técnico
  clientSigneeName?: string;
  clientSigneeRegistration?: string;
  clientSigneeRole?: string;
  clientSigneeContact?: string;
  cycle?: number;
  billingMonth?: string; // Mês da cobrança / competência cobrada na folha de atendimento (ex: "2026-09" exibido como "SET/2026")
  completionLatitude?: number;
  completionLongitude?: number;
  completionAccuracy?: number;
  rejectionReason?: string;
  adminApproved?: boolean;
  approvedAt?: string;
  approvedBy?: string;
  finishedAt?: string;
  techFinalizedAt?: string;
  techFinalized?: boolean;
}

export interface RouteMonthlyPlanning {
  id: string; // "month_routeName"
  month: string;
  routeName: string;
  isPlannedForMonth?: boolean;
  plannedDate?: string;
  returnDate?: string;
  routeNotes?: string;
  routeColor?: string;
  routeStatus?: MaintenanceStatus;
  routeEstimatedCost?: number;
  routeActualCost?: number;
  routeServiceOrdersCount?: number;
  routeServicesValue?: number;
  routePreventiveCount?: number;
  routeAttachmentUrl?: string;
  routeMap1Url?: string;
  routeMap2Url?: string;
  routeCostItems?: RouteCostItem[];
  routeCardId?: string;
  selectedAddressIds?: string[];
}

export interface EquipmentChecklistItem {
  equipmentId: string;
  checked: boolean;
  notes?: string;
  skipped?: boolean;
  justification?: string;
  checklistAnswers?: Record<string, boolean>;
  photos?: string[];
  checkedAt?: string;
  requestedRemoval?: boolean;
  removalReason?: string;
  requestedRemovalAt?: string;
}

export interface TravelCard {
  id: string;
  lastFourDigits: string;
  bank: string;
  holderName: string;
  createdAt?: any;
}

export interface RouteCostItem {
  id: string;
  description: string;
  value: number;
  date?: string;
  category?: string;
}

export type RouteExpenseStatus = 'pending' | 'approved' | 'rejected';

export interface RouteExpense {
  id: string;
  routeName: string;
  month: string; // YYYY-MM
  technicianId?: string;
  technicianName: string;
  plannedCostItemId?: string; // Optional link to a planned RouteCostItem id
  category?: 'Alimentação' | 'Hospedagem' | 'Combustível' | 'Pedágio' | 'Peças / Emergência' | 'Outros' | string;
  description: string;
  actualValue: number;
  expenseDate: string; // YYYY-MM-DD
  receiptUrl?: string; // photo/file URL or base64
  receiptAttachment?: Attachment;
  status: RouteExpenseStatus;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: any;
  reviewNotes?: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface Technician {
  id: string;
  name: string; // Nome curto/exibição no cronograma (ex: "JAILSON")
  fullName?: string; // Nome completo do técnico (ex: "Jailson Silva dos Santos")
  phone?: string; // Telefone / WhatsApp (ex: "(82) 99999-8888")
  cpf?: string; // CPF (ex: "000.000.000-00")
  role?: string; // Cargo / Função (ex: "Técnico de Refrigeração")
  createdAt?: any;
  pricePerMachine?: number;
  serviceOrderPrices?: Record<string, number>;
  pricePerCorrectiveOS?: number;
  pricePerJettingOS?: number;
  pin?: string;
  connectionStatus?: TechnicianConnectionStatus;
}

export interface TechnicianDailyUsageSummary {
  date: string;           // 'YYYY-MM-DD'
  reads: number;
  writes: number;
  deletes: number;
  queries: number;
  cacheHits: number;
  docBytes: number;
  imageBytes: number;
  avgLatencyMs: number;
  topCollection: string;
  reportedAt: string;     // ISO timestamp
}

export interface TechnicianConnectionStatus {
  technicianId: string; // ID, PIN or short name
  technicianName: string;
  isOnline: boolean;
  effectiveType?: string; // '5g' | '4g' | '3g' | '2g' | 'wifi' | 'slow-2g' | 'unknown'
  rttMs?: number;
  downlinkMbps?: number;
  pingMs?: number;
  lastSeenAt: string;
  pendingOfflineCount?: number;
  pingRequestedAt?: string;
  pingRespondedAt?: string;
  deviceInfo?: string;
  appVersion?: string;
  platform?: string;
  dailyUsage?: TechnicianDailyUsageSummary;
  updatedAt?: any;
}

export interface Adjustment {
  id: string;
  technicianName: string;
  month: string;
  description: string;
  value: number;
  type: 'discount' | 'bonus';
  createdAt?: string;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: any;
}

export enum TaskStatus {
  PENDING = 'pending',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed'
}

export enum TaskPriority {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high'
}

export interface TaskComment {
  id: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface TaskAttachment {
  name: string;
  url: string;
  type: 'link' | 'document';
  addedAt: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate?: string;
  taggedUserIds: string[];
  createdBy: string;
  createdByName?: string;
  createdAt: any;
  updatedAt?: any;
  comments?: TaskComment[];
  attachments?: TaskAttachment[];
}

export interface MuralPost {
  id: string;
  content: string;
  createdBy: string;
  createdByName?: string;
  createdAt: any;
  month: string; // bound to the active month e.g., '2026-06'
}

export interface Inspection {
  id: string;
  addressId: string;
  addressStreet?: string;
  clientId: string;
  clientName?: string;
  maintenanceRecordId?: string;
  maintenanceDate?: string; // date format yyyy-mm-dd
  month: string; // yyyy-mm
  inspectorId?: string;
  inspectorName?: string;
  status: 'pending' | 'completed';
  ratingEmoji?: string; // 😞, 😐, 🙂, 😍
  ratingComments?: string;
  photos?: string[];
  assignedAt: any;
  inspectedAt?: any;
}

export interface ContractPerformance {
  id?: string;
  clientId: string;
  month: string; // YYYY-MM
  openedOrders: number;
  closedOrders: number;
  sandblastings: number;
  totalValue: number;
  createdAt?: any;
  updatedAt?: any;
}

export interface DeviceSettings {
  id?: string;
  shortcutText: string;
  expirationDays: number;
  startTriggerEnabled: boolean;
  finishTriggerEnabled: boolean;
  soundAlertEnabled?: boolean;
  notifiedTechnicians: string[]; // array of technician IDs or names
}

export interface JettingControl {
  id?: string;
  addressId: string;
  clientName: string;
  addressStreet: string;
  equipmentsText: string; // details of the machines needing washing/jetting
  status: 'Pendente' | 'Em Andamento' | 'Concluído';
  serviceOrders: string; // O.S. numbers
  notes: string; // description
  updatedAt: any; // timestamp or ISO string
  recordId?: string;
  month?: string;
  technicianName?: string;
  checkedEquipments?: Record<string, { checked: boolean; os: string; }>;
}

export interface ServiceOrderItem {
  code: string;
  description: string;
  unit: string;
  quantity: number;
  unitValue: number;
  discountPercent: number;
  totalValue: number;
}

export interface ServiceOrder {
  id: string; // Unique system-generated identifier, never changes and cannot be duplicated
  osNumber: string; // The user-facing O.S. number (default "00000", editable only once)
  osNumberChanged?: boolean; // Tracking if the O.S. number has been edited once from "00000"
  initialOsNumber?: string; // Original ID generated by the system before user manual edition
  osNumberChangedAt?: string; // Timestamp ISO when the number was manually edited
  osNumberResetUsed?: boolean; // Whether the single-use 24h reset has been consumed
  osNumberResetAt?: string; // Timestamp ISO when the reset was consumed
  clientId: string;
  clientName: string;
  clientCnpj?: string;
  clientEmail?: string;
  clientPhone?: string;
  clientAddress?: string;
  addressId: string;
  addressStreet?: string;
  
  // Related Equipment
  equipmentId?: string;
  equipmentName?: string;
  equipmentBrand?: string;
  equipmentSector?: string;
  equipmentBtus?: string;
  equipmentPatrimony?: string;
  
  status: 'aberta' | 'em_andamento' | 'pre_finalizada' | 'finalizada' | 'cancelada';
  type: string; // Ex: "MANUTENCAO CORRETIVA CONTRATO", "AVULSA", etc.
  isWorkshop?: boolean; // Indica se o equipamento se encontra recolhido na Oficina para conserto
  
  openedAt: any; // data/hora de abertura
  openedBy: string; // usuário que abriu
  finishedAt?: any; // data/hora de finalização
  externalOs?: string; // OS Externa
  plannedDate?: string; // Data agendada para atendimento (YYYY-MM-DD)
  
  description: string; // Descrição do problema
  diagnosis?: string; // Diagnóstico
  solution?: string; // Solução
  internalNotes?: string; // Observação interna entre setores (não exibida na folha de impressão da O.S.)
  technicalReport?: string; // Legado / compatibilidade
  routeNotes?: string; // Legado / compatibilidade com atendimento em campo
  
  services: ServiceOrderItem[];
  products: ServiceOrderItem[];
  totalValue: number;
  
  technicianId?: string; // ID do técnico responsável
  technician1?: string; // Nome do técnico responsável (compatibilidade com consultas do app Android)
  technicianName?: string; // Nome do técnico responsável (compatibilidade com consultas do app Android)
  technician2Id?: string; // ID do segundo técnico (opcional)
  technician2?: string; // Nome do segundo técnico (compatibilidade com consultas do app Android)
  authenticatedTeam?: string; // Ex: "Equipe autenticada no aplicativo JDSmartOS..."
  clientRepresentative?: string; // Nome do representante (ex: ALUÍSIO MELO SIMÕES FILHO)
  clientRepresentativeMatricula?: string; // Matrícula do representante (ex: 0813)
  clientRepresentativeRole?: string; // Função do representante / fiscal
  clientRepresentativeContact?: string; // E-mail ou contato do representante / fiscal
  clientSigneeName?: string;
  clientSigneeRegistration?: string;
  clientSigneeRole?: string;
  clientSigneeContact?: string;
  serviceCompany?: string; // ID da empresa prestadora configurada
  
  photos?: string[]; // fotos anexadas do app (carregadas sob demanda quando externalizadas)
  techSignature?: string; // Assinatura digital do Técnico (Base64)
  clientSignature?: string; // Assinatura digital do Representante do Cliente (Base64)
  clientSignatureDate?: string; // Data e hora exata da assinatura do cliente
  hasClientSignature?: boolean; // Indicador leve de presença de assinatura do cliente (sem trafegar Base64 na listagem)
  hasTechSignature?: boolean; // Indicador leve de presença de assinatura do técnico
  photoCount?: number; // Quantidade de fotos anexadas na subcoleção de mídia
  mediaExternalized?: boolean; // True quando fotos e assinaturas foram movidas para serviceOrders/{id}/media/attachments
  techFinalized?: boolean; // Finalizada pelo técnico em campo
  techFinalizedAt?: string; // Data e hora em que o técnico finalizou em campo
  adminFinalized?: boolean; // Finalizada formalmente pelo Administrativo
  adminFinalizedAt?: string; // Data e hora em que o administrativo finalizou formalmente
  itineraryOrder?: number; // Ordem cronológica da visita no Roteiro Diário
  shareSignatureToken?: string; // Token único do link temporário de assinatura
  shareSignatureCreatedAt?: string; // Data/hora em que o link de assinatura foi gerado
  shareSignatureExpiresAt?: string; // Data/hora de expiração do link (48h de validade)
  linkedWorkshopCallId?: string; // ID do chamado de oficina gerado automaticamente ao ativar isWorkshop
  hasTechnicalReport?: boolean; // Indica que já existe um Laudo Técnico salvo para esta O.S.
  technicalReportId?: string; // ID do Laudo Técnico vinculado
  createdAt: any;
  updatedAt?: any;
}

export interface TechnicalReportPhoto {
  url: string;
  caption?: string;
}

export interface TechnicalReport {
  id: string;
  serviceOrderId: string;
  osNumber: string;
  externalOs?: string;
  serviceCompany?: string;
  clientId: string;
  clientName: string;
  clientCnpj?: string;
  addressId?: string;
  addressLabel: string;
  equipmentId?: string;
  equipmentName?: string;
  equipmentBrand?: string;
  equipmentBtus?: string;
  equipmentSector?: string;
  equipmentPatrimony?: string;
  verdict?: string;
  defectPresented: string;
  inspectionPerformed: string;
  recommendedSolution: string;
  issueDate: string; // YYYY-MM-DD
  photos: TechnicalReportPhoto[];
  technicianNames: string;
  techSignature?: string;
  authenticatedTeam?: string;
  clientRepresentative?: string;
  clientRepresentativeMatricula?: string;
  clientRepresentativeRole?: string;
  clientSignature?: string;
  clientSignatureDate?: string;
  coordinatorName: string;
  coordinatorRole?: string;
  coordinatorSignature?: string;
  engineerName?: string;
  engineerTitle?: string;
  engineerCrea?: string;
  createdByName?: string;
  createdAt?: any;
  updatedAt?: any;
}

export const isOSRecord = (r: any): boolean => {
  if (!r) return false;
  if (typeof r.id === 'string' && (r.id.includes('_os_') || r.id.startsWith('OS_') || r.id.startsWith('os_'))) return true;
  if (typeof r.notes === 'string' && (r.notes.includes('[O.S.') || r.notes.startsWith('[O.S.'))) return true;
  if (typeof r.routeNotes === 'string' && (r.routeNotes.includes('[O.S.') || r.routeNotes.startsWith('[O.S.'))) return true;
  return false;
};

export interface TechOSDraft {
  id: string; // Ex: 'draft_1726912345678'
  savedAt: string;
  clientId: string;
  clientName?: string;
  addressId: string;
  addressStreet?: string;
  equipmentId?: string;
  equipmentName?: string;
  equipmentBrand?: string;
  equipmentSector?: string;
  equipmentBtus?: string;
  equipmentPatrimony?: string;
  type: string;
  openedAt: string;
  openedBy: string;
  plannedDate?: string;
  description: string;
  diagnosis?: string;
  solution?: string;
  internalNotes?: string;
  technicalReport?: string;
  services: ServiceOrderItem[];
  products: ServiceOrderItem[];
  technicianId?: string;
  technician2Id?: string;
  authenticatedTeam?: string;
  clientRepresentative?: string;
  clientRepresentativeMatricula?: string;
  clientRepresentativeRole?: string;
  clientRepresentativeContact?: string;
  serviceCompany?: string;
  photos: string[];
  techSignature?: string;
  clientSignature?: string;
  clientSignatureDate?: string;
}

export interface ServiceCompanyConfig {
  id: string;
  shortName: string;
  fullName: string;
  cnpj: string;
  ie: string;
  im: string;
  address: string;
  email: string;
  phone: string;
  logoUrl?: string; // Logotipo personalizado em Base64 ou URL
}

export interface ServiceOrderSettings {
  id: string; // Ex: "os_settings"
  maintenanceTypes: string[];
  companies: ServiceCompanyConfig[];
}

export interface ClientPriceOverride {
  price: number;
  discountPercent?: number;
}

export interface ServiceCatalogItem {
  id: string;
  code: string;
  description: string;
  type: 'product' | 'service';
  category?: string; // Categoria do produto/serviço (ex: Gases Refrigerantes, Peças, Elétrica, etc.)
  unit: string;
  defaultPrice: number;
  defaultDiscountPercent?: number;
  clientPrices?: Record<string, ClientPriceOverride>; // clientId -> { price: number, discountPercent?: number }
  active?: boolean;
  order?: number; // Ordem de exibição personalizada (drag and drop)
  notes?: string;
  createdAt?: any;
  updatedAt?: any;
}



