-- CreateEnum
CREATE TYPE "MaritalStatus" AS ENUM ('SINGLE', 'MARRIED', 'DIVORCED', 'WIDOWED');

-- CreateEnum
CREATE TYPE "EducationDegree" AS ENUM ('DIPLOMA', 'ASSOCIATE', 'BACHELOR', 'MASTER', 'DOCTORATE', 'OTHER');

-- DropForeignKey
ALTER TABLE "Attendance" DROP CONSTRAINT "Attendance_tenant_employee_fkey";

-- DropForeignKey
ALTER TABLE "EmploymentRecord" DROP CONSTRAINT "EmploymentRecord_tenant_employee_fkey";

-- DropForeignKey
ALTER TABLE "EmploymentRecord" DROP CONSTRAINT "EmploymentRecord_tenant_manager_fkey";

-- DropForeignKey
ALTER TABLE "EmploymentRecord" DROP CONSTRAINT "EmploymentRecord_tenant_position_fkey";

-- DropForeignKey
ALTER TABLE "EmploymentRecord" DROP CONSTRAINT "EmploymentRecord_tenant_unit_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalDefinition" DROP CONSTRAINT "LeaveApprovalDefinition_tenant_policy_version_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalInstance" DROP CONSTRAINT "LeaveApprovalInstance_tenant_definition_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalInstance" DROP CONSTRAINT "LeaveApprovalInstance_tenant_request_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepDefinition" DROP CONSTRAINT "LeaveApprovalStepDefinition_tenant_approver_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepDefinition" DROP CONSTRAINT "LeaveApprovalStepDefinition_tenant_definition_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepInstance" DROP CONSTRAINT "LeaveApprovalStepInstance_tenant_decided_by_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepInstance" DROP CONSTRAINT "LeaveApprovalStepInstance_tenant_definition_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepInstance" DROP CONSTRAINT "LeaveApprovalStepInstance_tenant_instance_fkey";

-- DropForeignKey
ALTER TABLE "LeaveApprovalStepInstance" DROP CONSTRAINT "LeaveApprovalStepInstance_tenant_resolved_approver_fkey";

-- DropForeignKey
ALTER TABLE "LeaveLimitDefinition" DROP CONSTRAINT "LeaveLimitDefinition_tenant_leave_type_fkey";

-- DropForeignKey
ALTER TABLE "LeaveLimitDefinition" DROP CONSTRAINT "LeaveLimitDefinition_tenant_policy_fkey";

-- DropForeignKey
ALTER TABLE "LeaveLimitDefinition" DROP CONSTRAINT "LeaveLimitDefinition_tenant_policy_version_fkey";

-- DropForeignKey
ALTER TABLE "LeavePolicyVersion" DROP CONSTRAINT "LeavePolicyVersion_tenant_policy_fkey";

-- DropForeignKey
ALTER TABLE "LeavePolicyVersion" DROP CONSTRAINT "LeavePolicyVersion_tenant_publisher_fkey";

-- DropForeignKey
ALTER TABLE "LeaveRequest" DROP CONSTRAINT "LeaveRequest_tenant_employee_fkey";

-- DropForeignKey
ALTER TABLE "LeaveRequest" DROP CONSTRAINT "LeaveRequest_tenant_leave_type_fkey";

-- DropForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" DROP CONSTRAINT "LeaveSubstitutionDefinition_tenant_primary_fkey";

-- DropForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" DROP CONSTRAINT "LeaveSubstitutionDefinition_tenant_stated_by_fkey";

-- DropForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" DROP CONSTRAINT "LeaveSubstitutionDefinition_tenant_step_fkey";

-- DropForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" DROP CONSTRAINT "LeaveSubstitutionDefinition_tenant_substitute_fkey";

-- DropForeignKey
ALTER TABLE "OrganizationUnit" DROP CONSTRAINT "OrganizationUnit_tenant_parent_fkey";

-- DropForeignKey
ALTER TABLE "Position" DROP CONSTRAINT "Position_tenant_unit_fkey";

-- CreateTable
CREATE TABLE "EmployeeProfile" (
    "id" UUID NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "first_name" VARCHAR(128),
    "last_name" VARCHAR(128),
    "father_name" VARCHAR(128),
    "mother_name" VARCHAR(128),
    "birth_date" DATE,
    "marital_status" "MaritalStatus",
    "national_code" VARCHAR(10),
    "education_degree" "EducationDegree",
    "phone_landline" VARCHAR(32),
    "phone_mobile" VARCHAR(32),
    "home_address" VARCHAR(512),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "EmployeeProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeProfile_employee_id_key" ON "EmployeeProfile"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeProfile_tenantId_employeeId_key" ON "EmployeeProfile"("tenant_id", "employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeProfile_tenantId_id_key" ON "EmployeeProfile"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "LeaveLimitDefinition_tenantId_leaveTypeId_effectiveFrom_idx" ON "LeaveLimitDefinition"("tenant_id", "leave_type_id", "effective_from");

-- AddForeignKey
ALTER TABLE "OrganizationUnit" ADD CONSTRAINT "OrganizationUnit_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "OrganizationUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Position" ADD CONSTRAINT "Position_organization_unit_id_fkey" FOREIGN KEY ("organization_unit_id") REFERENCES "OrganizationUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmploymentRecord" ADD CONSTRAINT "EmploymentRecord_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmploymentRecord" ADD CONSTRAINT "EmploymentRecord_manager_employee_id_fkey" FOREIGN KEY ("manager_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmploymentRecord" ADD CONSTRAINT "EmploymentRecord_organization_unit_id_fkey" FOREIGN KEY ("organization_unit_id") REFERENCES "OrganizationUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmploymentRecord" ADD CONSTRAINT "EmploymentRecord_position_id_fkey" FOREIGN KEY ("position_id") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attendance" ADD CONSTRAINT "Attendance_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "LeaveType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeavePolicyVersion" ADD CONSTRAINT "LeavePolicyVersion_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "LeavePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeavePolicyVersion" ADD CONSTRAINT "LeavePolicyVersion_published_by_employee_id_fkey" FOREIGN KEY ("published_by_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveLimitDefinition" ADD CONSTRAINT "LeaveLimitDefinition_policy_version_id_fkey" FOREIGN KEY ("policy_version_id") REFERENCES "LeavePolicyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveLimitDefinition" ADD CONSTRAINT "LeaveLimitDefinition_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "LeavePolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveLimitDefinition" ADD CONSTRAINT "LeaveLimitDefinition_leave_type_id_fkey" FOREIGN KEY ("leave_type_id") REFERENCES "LeaveType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalDefinition" ADD CONSTRAINT "LeaveApprovalDefinition_policy_version_id_fkey" FOREIGN KEY ("policy_version_id") REFERENCES "LeavePolicyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepDefinition" ADD CONSTRAINT "LeaveApprovalStepDefinition_approval_definition_id_fkey" FOREIGN KEY ("approval_definition_id") REFERENCES "LeaveApprovalDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepDefinition" ADD CONSTRAINT "LeaveApprovalStepDefinition_approver_employee_id_fkey" FOREIGN KEY ("approver_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" ADD CONSTRAINT "LeaveSubstitutionDefinition_approval_step_definition_id_fkey" FOREIGN KEY ("approval_step_definition_id") REFERENCES "LeaveApprovalStepDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" ADD CONSTRAINT "LeaveSubstitutionDefinition_primary_employee_id_fkey" FOREIGN KEY ("primary_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" ADD CONSTRAINT "LeaveSubstitutionDefinition_substitute_employee_id_fkey" FOREIGN KEY ("substitute_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveSubstitutionDefinition" ADD CONSTRAINT "LeaveSubstitutionDefinition_stated_by_employee_id_fkey" FOREIGN KEY ("stated_by_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalInstance" ADD CONSTRAINT "LeaveApprovalInstance_leave_request_id_fkey" FOREIGN KEY ("leave_request_id") REFERENCES "LeaveRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalInstance" ADD CONSTRAINT "LeaveApprovalInstance_approval_definition_id_fkey" FOREIGN KEY ("approval_definition_id") REFERENCES "LeaveApprovalDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepInstance" ADD CONSTRAINT "LeaveApprovalStepInstance_approval_instance_id_fkey" FOREIGN KEY ("approval_instance_id") REFERENCES "LeaveApprovalInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepInstance" ADD CONSTRAINT "LeaveApprovalStepInstance_approval_step_definition_id_fkey" FOREIGN KEY ("approval_step_definition_id") REFERENCES "LeaveApprovalStepDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepInstance" ADD CONSTRAINT "LeaveApprovalStepInstance_resolved_approver_employee_id_fkey" FOREIGN KEY ("resolved_approver_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaveApprovalStepInstance" ADD CONSTRAINT "LeaveApprovalStepInstance_decided_by_employee_id_fkey" FOREIGN KEY ("decided_by_employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeProfile" ADD CONSTRAINT "EmployeeProfile_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
