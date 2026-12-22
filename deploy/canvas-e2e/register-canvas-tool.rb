# Registers PacPort as an LTI 1.3 tool in a development Canvas and installs it in one course.
# Usage (in the Canvas checkout): curl -s https://<connector>/lti/config.json > pac_tool_config.json
#   docker compose exec -T web bundle exec rails runner /usr/src/app/register-canvas-tool.rb
# Prints the client_id and deployment_id to put in connector.json.
cfg = JSON.parse(File.read(ENV.fetch("PAC_TOOL_CONFIG", "/usr/src/app/pac_tool_config.json"))).deep_symbolize_keys
account = Account.default
user = Pseudonym.active.find_by(unique_id: ENV.fetch("PAC_ADMIN_LOGIN", ""))&.user || account.users.first
existing = DeveloperKey.where(oidc_initiation_url: cfg[:oidc_initiation_url], workflow_state: "active").first
if existing
  dk = existing
  reg = dk.lti_registration
  dk.update!(public_jwk: cfg[:public_jwk])
  reg.manual_configuration&.update!(public_jwk: cfg[:public_jwk]) rescue nil
else
  internal = Schemas::InternalLtiConfiguration.from_lti_configuration(cfg)
  reg = Lti::CreateRegistrationService.call(account:, created_by: user, registration_params: { name: cfg[:title] }, configuration_params: internal, binding_params: { workflow_state: "on" })
  dk = reg.developer_key
end
b = DeveloperKeyAccountBinding.find_or_initialize_by(account:, developer_key: dk)
b.workflow_state = "on"; b.save!
course = Course.where(name: ENV.fetch("PAC_COURSE_NAME", "Test Course 101")).first || Course.active.first
tool = ContextExternalTool.active.where(context: course, developer_key: dk).first
unless tool
  tool = reg.new_external_tool(course)
  tool.save!
end
puts "PACJSON" + { client_id: dk.global_id.to_s, deployment_id: tool.deployment_id, course_id: course.id, course_name: course.name, tool_id: tool.id }.to_json
