import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { DrizzleModule } from "./db/drizzle.module.js";
import { AuthModule } from "./modules/auth/auth.module.js";
import { AccessModule } from "./modules/access/access.module.js";
import { ActivityModule } from "./modules/activity/activity.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { HealthController } from "./health.controller.js";
import { JobsController } from "./jobs.controller.js";
import { TasksModule } from "./modules/tasks/tasks.module.js";
import { WorkspaceModule } from "./modules/workspace/workspace.module.js";
import { ChatModule } from "./modules/chat/chat.module.js";
import { ReactionsModule } from "./modules/reactions/reactions.module.js";
import { CyclesModule } from "./modules/cycles/cycles.module.js";
import { ViewsModule } from "./modules/views/views.module.js";
import { IntakeModule } from "./modules/intake/intake.module.js";
import { CommentsModule } from "./modules/comments/comments.module.js";
import { ProjectsModule } from "./modules/projects/projects.module.js";
import { TimeModule } from "./modules/time/time.module.js";
import { ResourcingModule } from "./modules/resourcing/resourcing.module.js";
import { CrmModule } from "./modules/crm/crm.module.js";
import { DocumentsModule } from "./modules/documents/documents.module.js";
import { FilesModule } from "./modules/files/files.module.js";
import { InboundModule } from "./modules/inbound/inbound.module.js";
import { IntegrationsModule } from "./modules/integrations/integrations.module.js";
import { CustomFieldsModule } from "./modules/custom-fields/custom-fields.module.js";
import { ExportModule } from "./modules/export/export.module.js";
import { PortalModule } from "./modules/portal/portal.module.js";
import { SearchModule } from "./modules/search/search.module.js";
import { LinkedFilesModule } from "./modules/linked-files/linked-files.module.js";
import { TrashModule } from "./modules/trash/trash.module.js";
import { ImportModule } from "./modules/import/import.module.js";
import { FinanceModule } from "./modules/finance/finance.module.js";
import { AccountingModule } from "./modules/accounting/accounting.module.js";
import { AutomationsModule } from "./modules/automations/automations.module.js";
import { IntegrationApiModule } from "./modules/integration-api/integration-api.module.js";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DrizzleModule,
    AuthModule,
    AccessModule,
    ActivityModule,
    NotificationsModule,
    TasksModule,
    WorkspaceModule,
    ChatModule,
    FilesModule,
    ReactionsModule,
    CyclesModule,
    ViewsModule,
    IntakeModule,
    CommentsModule,
    ProjectsModule,
    TimeModule,
    ResourcingModule,
    CrmModule,
    DocumentsModule,
    InboundModule,
    IntegrationsModule,
    CustomFieldsModule,
    ExportModule,
    PortalModule,
    SearchModule,
    LinkedFilesModule,
    TrashModule,
    ImportModule,
    FinanceModule,
    AccountingModule,
    AutomationsModule,
    IntegrationApiModule,
  ],
  controllers: [HealthController, JobsController],
})
export class AppModule {}
