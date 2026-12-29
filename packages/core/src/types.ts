/**
 * PinoBot 核心契约与平台无关类型定义（对齐架构设计与接口契约 v0.2.0）。
 */

export type ChannelType = 'dingtalk' | 'feishu' | 'qq-onebot' | 'local-webui';
export type ConversationKind = 'direct' | 'group';

export interface GroupOverrideConfig {
  channel: ChannelType;
  conversationId: string;
  label?: string;
  groupName?: string;
  enabled: boolean;
  proactiveInGroup?: boolean;
  proactiveMessageThreshold?: number;
  proactiveReplyProbability?: number;
  proactivePseudoRandom?: boolean;
  proactivePseudoRandomStep?: number;
  proactiveMinIntervalSeconds?: number;
  cooldownNotice?: boolean;
  enableRepeater?: boolean;
  memoryAutoLearn?: boolean;
  enablePrimaryStyle?: boolean;
  disableStyleAll?: boolean;
  primaryStyleOverride?: string;
  extraStylesOverride?: ChatStyleExtraEntry[];
  readOnly?: boolean;
  personaOverride?: string;
  moderation?: Partial<GroupModerationPolicy>;
  memeEnabled?: boolean;
}

export interface ChatStyleExtraEntry {
  style: string;
  probability: number;
  maxChars?: number;
  maxLines?: number;
}

export interface ChatStyleGlossaryEntry {
  term: string;
  meaning: string;
}

export interface ChatStyleReplacementEntry {
  from: string;
  to: string;
}

export interface ChatStyleGroupOverride {
  channel?: ChannelType;
  conversationId: string;
  enabled?: boolean;
  disableAll?: boolean;
  enablePrimaryStyle?: boolean;
  primaryStyle?: string;
  extraStyles?: ChatStyleExtraEntry[];
}

export interface ChatStyleConfig {
  enabled: boolean;
  skillDir: string;
  primaryStyle: string;
  extraStyles: ChatStyleExtraEntry[];
  maxChars: number;
  maxLines: number;
  glossary: ChatStyleGlossaryEntry[];
  bannedPatterns: string[];
  replacements: ChatStyleReplacementEntry[];
  stripMarkdown: boolean;
  stripTrailingPeriod: boolean;
  groupOverrides: ChatStyleGroupOverride[];
}

export interface ModerationWordRule {
  id: number;
  channel: MemoryChannel;
  scopeId: string;
  keyword: string;
  score: number;
  active: boolean;
  createdAt: number;
}

export interface ModerationBlacklistEntry {
  id: number;
  channel: MemoryChannel;
  scopeId: string;
  userId: string;
  reason?: string;
  active: boolean;
  createdAt: number;
}

export interface GroupModerationPolicy {
  enabled: boolean;
  scoreThreshold: number;
  autoDelete: boolean;
  sendNotice: boolean;
  autoMute: boolean;
  muteThreshold: number;
  muteMinutes: number;
  autoKick: boolean;
  kickThreshold: number;
  windowMinutes: number;
  dryRun?: boolean;
  blockCardMessage?: boolean;
  blockForwardMessage?: boolean;
  strongKeywords?: string[];
  whitelistKeywords?: string[];
  whitelistUserIds?: string[];
  enableJoinRequestReview?: boolean;
  aiModerationEnabled?: boolean;
  aiModerationAllowKickPropose?: boolean;
}

export interface MemePolicyConfig {
  enabled: boolean;
  memeRoot: string;
  probability: number;
  minIntervalSeconds: number;
  maxPerHour: number;
  recentLimit: number;
}

export interface ProactiveDirectTarget {
  channel: Exclude<ChannelType, 'local-webui'>;
  userId: string;
  label?: string;
}

export interface ProactiveDirectConfig {
  enabled: boolean;
  targets: ProactiveDirectTarget[];
  quietStartHour: number;
  quietEndHour: number;
  maxPerDay: number;
  maxChars: number;
  checkIntervalMinutes: number;
}

export interface SocialPolicyConfig {
  proactiveInGroup: boolean;
  quoteMode: 'smart' | 'always' | 'off';
  burstInitialMs: number;
  burstMaxWaitMs: number;
  burstMaxMessages: number;
  lockMaxDurationMs: number;
  ackHintText: string;
  proactiveMessageThreshold?: number;
  proactiveReplyProbability?: number;
  proactivePseudoRandom?: boolean;
  proactivePseudoRandomStep?: number;
  proactiveMinIntervalSeconds?: number;
}

export interface MonitorQueryOptions {
  startMs?: number;
  endMs?: number;
  channel?: string;
  conversationId?: string;
  priceInputPerM?: number;
  priceOutputPerM?: number;
  priceCachePerM?: number;
}

export interface MonitorDailyBucket {
  date: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  tokensIn: number;
  tokensOut: number;
  cacheTokens: number;
  estimatedCostCny: number;
}

export interface MonitorChannelStat {
  channel: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  tokensIn: number;
  tokensOut: number;
  cacheTokens: number;
  cacheHitRate: number;
}

export interface MonitorConversationStat {
  channel: string;
  conversationId: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  tokensIn: number;
  tokensOut: number;
  cacheTokens: number;
  cacheHitRate: number;
  avgLatencyMs: number;
}

export interface MonitorHourlyBucket {
  hour: string;
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  tokensIn: number;
  tokensOut: number;
  cacheTokens: number;
  estimatedCostCny: number;
}

export interface ChatSessionRecord {
  sessionId: string;
  title: string;
  origin: string;
  channel: string;
  titleAuto: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ChatSessionMessage {
  id: number;
  sessionId: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  runId?: string;
  createdAt: number;
}

export interface MonitorSummary {
  totalRuns: number;
  completedRuns: number;
  failedRuns: number;
  waitingApprovalRuns: number;
  successRate: number;
  failRate: number;
  tokensIn: number;
  tokensOut: number;
  cacheTokens: number;
  cacheHitRate: number;
  estimatedCostCny: number;
  avgLatencyMs: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  latencyP99Ms: number;
  daily: MonitorDailyBucket[];
  hourly?: MonitorHourlyBucket[];
  byChannel: MonitorChannelStat[];
  byConversation: MonitorConversationStat[];
  recentRuns: Array<{
    runId: string;
    channel: string;
    conversationId: string;
    origin: string;
    status: string;
    tokensIn: number;
    tokensOut: number;
    cacheTokens: number;
    durationMs: number;
    error?: string;
    startedAt: number;
  }>;
}

export interface CanonicalAttachment {
  kind: 'image' | 'sticker' | 'file' | 'audio' | 'video' | 'card';
  id?: string;
  name?: string;
  url?: string;
  mimeType?: string;
  isSticker?: boolean;
  sizeBytes?: number;
  meta?: Record<string, unknown>;
}

export interface CanonicalSender {
  id: string;
  displayName: string;
  role: 'owner' | 'admin' | 'member';
  isBot?: boolean;
}

export interface CanonicalMessage {
  channel: ChannelType;
  conversationId: string;
  conversationKind: ConversationKind;
  messageId: string;
  sender: CanonicalSender;
  text: string;
  attachments: CanonicalAttachment[];
  mentionsBot: boolean;
  mentionedUserIds: string[];
  quote?: {
    messageId: string;
    senderId?: string;
    text?: string;
  };
  timestamp: number;
  raw?: unknown;
}

export interface CardActionEvent {
  channel: ChannelType;
  ticketId: string;
  decision: 'approved' | 'rejected';
  actorId: string;
  conversationId: string;
  channelMessageId?: string;
  timestamp: number;
}

export type CanonicalEvent =
  | { type: 'message'; message: CanonicalMessage }
  | { type: 'card_action'; action: CardActionEvent }
  | { type: 'lifecycle'; channel: ChannelType; status: 'connected' | 'disconnected' | 'error'; detail?: string };

export interface ReplyDeliveryRequest {
  channel: ChannelType;
  conversationId: string;
  text: string;
  mentionUserIds?: string[];
  quoteMessageId?: string;
  noQuote?: boolean;
  files?: Array<{ name: string; localPath: string; mimeType?: string }>;
  images?: Array<{ localPath?: string; base64?: string; mimeType?: string }>;
}

export interface ReplyDeliveryResult {
  ok: boolean;
  messageId?: string;
  usedFallbackApi?: boolean;
  error?: string;
}

export interface ReplyDeliveryPort {
  send(req: ReplyDeliveryRequest): Promise<ReplyDeliveryResult>;
}

export interface ChannelCapabilities {
  supportsQuote: boolean;
  supportsMention: boolean;
  supportsReaction: boolean;
  supportsInteractiveCard: boolean;
  supportsFileUpload: boolean;
  supportsStreamingEdit: boolean;
  supportsModeration?: boolean;
  supportsImageSend?: boolean;
  maxTextLength: number;
}

export interface ApprovalCardPayload {
  ticketId: string;
  title: string;
  summary: string;
  diffPreview?: string;
  riskLevel: ToolRiskLevel;
  expiresAt: number;
}

export interface ChannelAdapter {
  readonly channel: ChannelType;
  readonly capabilities: ChannelCapabilities;
  start(onEvent: (event: CanonicalEvent) => void): Promise<void>;
  stop(): Promise<void>;
  sendMessage(req: ReplyDeliveryRequest): Promise<ReplyDeliveryResult>;
  deleteMessage?(conversationId: string, messageId: string): Promise<{ ok: boolean; error?: string }>;
  muteMember?(conversationId: string, userId: string, durationSec: number): Promise<{ ok: boolean; error?: string }>;
  kickMember?(conversationId: string, userId: string): Promise<{ ok: boolean; error?: string }>;
  listGroups?(): Promise<Array<{ id: string; name: string }>>;
  isGroupAllowed?(groupId: string): boolean;
  sendApprovalCard(
    conversationId: string,
    payload: ApprovalCardPayload,
  ): Promise<{ ok: boolean; channelMessageId?: string; error?: string }>;
  updateApprovalCard(
    channelMessageId: string,
    state: 'approved' | 'rejected' | 'expired' | 'conflict',
    note?: string,
  ): Promise<void>;
}

export type MemoryScopeKind = 'global' | 'group' | 'user';
export type MemoryChannel = ChannelType | 'global';

export interface MemoryRecord {
  id: number;
  channel: MemoryChannel;
  scopeKind: MemoryScopeKind;
  scopeId: string;
  category: string;
  content: string;
  sourceRef?: string;
  contentHash: string;
  createdAt: number;
  updatedAt: number;
}

export type PluginInstallSource = 'builder' | 'market' | 'local-zip';

export interface PluginStateRecord {
  pluginId: string;
  version: string;
  enabled: boolean;
  faultCount: number;
  disabledReason?: string;
  installedFrom: PluginInstallSource;
  updatedAt: number;
}

export interface ScheduledTaskRecord {
  taskId: string;
  ownerPlugin?: string;
  kind: 'cron' | 'once';
  expr: string;
  payloadJson: string;
  status: 'active' | 'paused' | 'done' | 'failed';
  nextRunAt?: number;
  lastRunAt?: number;
  lastError?: string;
  createdAt: number;
}

export type ToolRiskLevel =
  | 'L0_READ'
  | 'L1_WRITE_REVERSIBLE'
  | 'L2_WRITE_APPROVAL'
  | 'L3_RESTRICTED';

export type ToolOrigin = 'local-webui' | 'owner-direct' | 'member-direct' | 'group' | 'scheduler' | 'builder';

export interface ToolExecutionContext {
  runId: string;
  origin: ToolOrigin;
  channel: ChannelType;
  conversationId: string;
  senderId: string;
  senderRole: CanonicalSender['role'];
  taintedByUntrustedInput: boolean;
  signal: AbortSignal;
  traceId: string;
}

export interface ToolActionDescription {
  title: string;
  summary: string;
  diffPreview?: string;
  /** 若提供，则在生成审批单时计算并持久化 SHA-256，恢复时执行乐观锁校验 */
  targetPathForLock?: string;
}

export interface AgentTool<TArgs = Record<string, any>> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  riskLevel: ToolRiskLevel;
  timeoutMs?: number;
  terminal?: boolean;
  /** 若为 true，执行后将本轮 Run 标记为 tainted，后续 L1 写操作自动提级为 L2 审批 */
  untrustedSource?: boolean;
  /** 允许调用该工具的角色列表；不填时沿用默认风险等级策略 */
  allowedRoles?: Array<CanonicalSender['role']>;
  /** 非 L0_READ 工具是否允许在群聊中执行（默认 false；群管工具显式设为 true） */
  allowInGroup?: boolean;
  /** 若为 true，仅允许在外部 IM 群聊中挂载与执行（硬排除 local-webui 与私聊） */
  onlyGroup?: boolean;
  requiresApproval?(args: TArgs, ctx: ToolExecutionContext): boolean;
  describeAction?(args: TArgs, ctx: ToolExecutionContext): ToolActionDescription;
  execute(args: TArgs, ctx: ToolExecutionContext): Promise<string>;
}

export interface ToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  images?: string[];
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheTokens: number;
  reasoningTokens?: number;
}

export interface ChatRequest {
  system: string;
  user: string;
  messages?: ChatMessage[];
  tools?: ToolSchema[];
  toolChoice?: 'auto' | 'none' | 'required';
  images?: string[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  model?: string;
  disableThinking?: boolean;
}

export interface ChatResult {
  ok: boolean;
  text?: string;
  toolCalls?: ToolCall[];
  error?: string;
  status?: number;
  finishReason?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_cache_hit_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
    prompt_tokens_details?: { cached_tokens?: number };
    cached_tokens?: number;
    cache_read_input_tokens?: number;
  };
  degradedToText?: boolean;
  retries?: number;
}

export type LlmCaller = (request: ChatRequest) => Promise<ChatResult>;

export interface ToolTraceEntry {
  round: number;
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  durationMs: number;
  resultChars: number;
  resultSnippet?: string;
  error?: string;
}

export type AgentRunStatus =
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'rejected'
  | 'aborted_conflict'
  | 'expired'
  | 'degraded'
  | 'failed';

export interface AgentRunSnapshot {
  runId: string;
  version: 2;
  status: AgentRunStatus;
  origin: ToolOrigin;
  channel: ChannelType;
  conversationId: string;
  senderId: string;
  senderRole: CanonicalSender['role'];
  system: string;
  round: number;
  maxRounds: number;
  deadlineMs: number;
  messages: ChatMessage[];
  roundToolCalls: Array<{ id: string; name: string; args: Record<string, any> }>;
  completedToolOutputs: Record<string, string>;
  pendingApprovalCallIds: string[];
  taintedByUntrustedInput: boolean;
  lastCallSignature?: string;
  repeatCallCount: number;
  usage: TokenUsage;
  updatedAt: number;
}

export type ApprovalTicketStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'conflict';

export interface ApprovalTicket {
  ticketId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  riskLevel: ToolRiskLevel;
  title: string;
  summary: string;
  diffPreview?: string;
  targetPath?: string;
  expectedSha256?: string;
  argsJson: string;
  channel: ChannelType;
  conversationId: string;
  approverId: string;
  status: ApprovalTicketStatus;
  channelMessageId?: string;
  expiresAt: number;
  createdAt: number;
  resolvedAt?: number;
}

export interface AgentStepRecord {
  id?: number;
  runId: string;
  round: number;
  stepType: 'llm' | 'tool' | 'guard' | 'approval' | 'ack' | 'system';
  toolName?: string;
  argsJson?: string;
  resultSnippet?: string;
  ok: boolean;
  durationMs: number;
  error?: string;
  createdAt: number;
}

export interface WorkspaceGrant {
  id: string;
  label: string;
  realPath: string;
  access: 'read-only' | 'read-write';
  allowInOwnerDirect: boolean;
  allowReadInGroup: boolean;
  createdAt: number;
}

export type FileOperationKind = 'create' | 'patch' | 'overwrite' | 'soft_delete' | 'restore';

export interface FileDiffSummary {
  path: string;
  operation: FileOperationKind;
  bytesBefore: number;
  bytesAfter: number;
  linesAdded: number;
  linesRemoved: number;
  preview: string;
}

export interface FileSnapshot {
  snapshotId: string;
  runId?: string;
  grantId: string;
  targetPath: string;
  operation: FileOperationKind;
  backupPath?: string;
  sha256Before?: string;
  createdAt: number;
}

export type TrashRestoreConflictStrategy = 'backup_existing' | 'rename' | 'abort';

export interface TrashItem {
  trashId: string;
  grantId: string;
  runId?: string;
  originalPath: string;
  trashPath: string;
  sizeBytes: number;
  sha256: string;
  status: 'active' | 'restored' | 'purged';
  deletedAt: number;
  expiresAt: number;
  restoredAt?: number;
}
