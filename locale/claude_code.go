package locale

// Messages of the Claude Code plugin endpoints (tool-check guard and external findings).
func init() {
	RegisterAll(map[string]map[Lang]string{
		"The command runs a network tool, but no target could be identified; confirm that the target is authorized": {
			En:     "The command runs a network tool, but no target could be identified; confirm that the target is authorized",
			Ko:     "네트워크 도구를 실행하는 명령이지만 대상을 식별할 수 없습니다. 대상이 허가된 범위인지 확인하세요",
			ZhHans: "该命令运行网络工具，但无法识别目标；请确认目标已获授权",
			ZhHant: "此命令執行網路工具，但無法識別目標；請確認目標已獲授權",
			Ja:     "ネットワークツールを実行するコマンドですが、対象を特定できません。対象が許可された範囲か確認してください",
			Es:     "El comando ejecuta una herramienta de red, pero no se pudo identificar el objetivo; confirma que el objetivo está autorizado",
		},
		"The task has no enabled allow rule; add the targets you are authorized to test as allow rules before testing from Claude Code": {
			En:     "The task has no enabled allow rule; add the targets you are authorized to test as allow rules before testing from Claude Code",
			Ko:     "작업에 활성화된 허용 규칙이 없습니다. Claude Code에서 테스트하기 전에 테스트 권한이 있는 대상을 허용 규칙으로 추가하세요",
			ZhHans: "该任务没有已启用的允许规则；从 Claude Code 测试前，请将获授权测试的目标添加为允许规则",
			ZhHant: "此任務沒有已啟用的允許規則；從 Claude Code 測試前，請將獲授權測試的目標新增為允許規則",
			Ja:     "タスクに有効な許可ルールがありません。Claude Code からテストする前に、テストを許可された対象を許可ルールとして追加してください",
			Es:     "La tarea no tiene ninguna regla de permiso habilitada; añade como reglas de permiso los objetivos que estás autorizado a probar antes de probar desde Claude Code",
		},
		"vulnclass and summary are required": {
			En:     "vulnclass and summary are required",
			Ko:     "vulnclass와 summary는 필수입니다",
			ZhHans: "vulnclass 和 summary 为必填项",
			ZhHant: "vulnclass 與 summary 為必填項",
			Ja:     "vulnclass と summary は必須です",
			Es:     "vulnclass y summary son obligatorios",
		},
	})
}
