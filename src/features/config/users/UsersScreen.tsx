import { ButtonGroup, Heading, Text } from '../../../design-system';
import { useState, useEffect, useMemo, useRef } from "react";
import type { UserProfile } from "../domain/types";
import { useAuth } from "../../../contexts/AuthContext";
import { useConfig } from "../../../contexts/ConfigContext";
import {
  Users,
  Shield,
  Trash2,
  AlertCircle,
  Pencil,
  RefreshCw,
  Search,
  Eye,
  EyeOff,
} from "lucide-react";
import { useConfirmationModal } from "../../../hooks/useConfirmationModal";
import { formatProfileLabel } from "../../../lib/accessControl";
import { toast } from "../../../lib/toast";
import { UsersSkeleton, PanelAdaptiveLoadingFrame } from '../../../design-system';
import {
  Alert,
  Badge,
  Button,
  Card,
  KpiCard,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  SortableTableHead,
  TableHeader,
  TableRow,
  FilterSelect,
  IconButton,
  Surface,
  useTableSorting,
  useSortedTableRows,
} from "../../../design-system";
import { FALLBACK_PROFILES } from "./shared/usersSettingsConstants";
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
} from "./data/usersRepository";

type UsersScreenProps = {
  createDialogOpen: boolean;
  onCreateDialogOpenChange: (open: boolean) => void;
};

export default function UsersScreen({ createDialogOpen, onCreateDialogOpenChange }: UsersScreenProps) {
  const { user, refreshProfile, role: currentRole } = useAuth();
  const { accessProfiles, getRoleModulePermission } = useConfig();
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [usersLoadError, setUsersLoadError] = useState(false);
  const [newUserUsername, setNewUserUsername] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPassword, setNewUserPassword] = useState("");
  const [newUserPasswordVisible, setNewUserPasswordVisible] = useState(false);
  const [newUserRole, setNewUserRole] = useState("observer");
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [editUserUsername, setEditUserUsername] = useState("");
  const [editUserEmail, setEditUserEmail] = useState("");
  const [editUserPassword, setEditUserPassword] = useState("");
  const [editUserPasswordVisible, setEditUserPasswordVisible] = useState(false);
  const [editUserRole, setEditUserRole] = useState("observer");
  const [actionLoading, setActionLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [profileFilter, setProfileFilter] = useState("all");
  const { sorting, sortBy } = useTableSorting<"username" | "role" | "created_at">("username");
  const usersLoadRequestIdRef = useRef(0);
  const { requestConfirmation, ConfirmationDialog } = useConfirmationModal();
  const canManageUsers = getRoleModulePermission(
    currentRole,
    "config-users",
  ).can_edit;

  const profileOptions = useMemo(
    () =>
      accessProfiles.length > 0
        ? accessProfiles.map((profile) => ({
            value: profile.slug,
            label: formatProfileLabel(profile.slug, profile.name),
          }))
        : FALLBACK_PROFILES,
    [accessProfiles],
  );

  const profileBySlug = useMemo(
    () => new Map(accessProfiles.map((profile) => [profile.slug, profile])),
    [accessProfiles],
  );

  const filteredUsers = useMemo(() => {
    const normalizedTerm = searchTerm.trim().toLocaleLowerCase("pt-BR");
    return users.filter((userProfile) => {
      if (profileFilter !== "all" && userProfile.role !== profileFilter) return false;
      if (!normalizedTerm) return true;
      const profile = profileBySlug.get(userProfile.role);
      const profileLabel = formatProfileLabel(userProfile.role, profile?.name);
      return [userProfile.username, userProfile.email, userProfile.role, profileLabel]
        .filter(Boolean)
        .some((value) => value.toLocaleLowerCase("pt-BR").includes(normalizedTerm));
    });
  }, [profileBySlug, searchTerm, profileFilter, users]);
  const sortedUsers = useSortedTableRows(filteredUsers, sorting, (userProfile, key) => {
    if (key === "username") return userProfile.username || userProfile.email || "";
    if (key === "role") return formatProfileLabel(userProfile.role, profileBySlug.get(userProfile.role)?.name);
    return userProfile.created_at ?? null;
  });

  useEffect(() => {
    void loadUsers();
    return () => {
      usersLoadRequestIdRef.current += 1;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadUsers = async () => {
    const requestId = ++usersLoadRequestIdRef.current;
    setLoading(true);
    try {
      const nextUsers = await listUsers();
      if (requestId !== usersLoadRequestIdRef.current) return;
      setUsers(nextUsers);
      setUsersLoadError(false);
    } catch (error) {
      console.error("Erro ao carregar usuários:", error);
      if (requestId === usersLoadRequestIdRef.current) {
        setUsersLoadError(true);
        showMessage("error", "Não foi possível carregar os usuários.");
      }
    } finally {
      if (requestId === usersLoadRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const showMessage = (type: "success" | "error", text: string) => {
    if (type === "success") {
      toast.success(text);
    } else {
      toast.error(text);
    }
  };

  const resetCreateForm = () => {
    setNewUserUsername("");
    setNewUserEmail("");
    setNewUserPassword("");
    setNewUserPasswordVisible(false);
    setNewUserRole(profileOptions[0]?.value ?? "observer");
    onCreateDialogOpenChange(false);
  };

  const resetEditForm = () => {
    setEditingUser(null);
    setEditUserPassword("");
    setEditUserPasswordVisible(false);
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionLoading(true);

    try {
      const trimmedUsername = newUserUsername.trim();
      const trimmedEmail = newUserEmail.trim();

      if (!trimmedUsername) {
          showMessage("error", "Informe um nome de usuário.");
        return;
      }

      if (!trimmedEmail) {
        showMessage("error", "Informe um e-mail válido.");
        return;
      }

      if (newUserPassword.length < 6) {
        showMessage("error", "A senha deve ter pelo menos 6 caracteres");
        return;
      }

      await createUser({
        email: trimmedEmail,
        password: newUserPassword,
        username: trimmedUsername,
        role: newUserRole,
      });

      showMessage("success", "Usuário criado com sucesso.");
      resetCreateForm();
      await loadUsers();
    } catch (error: unknown) {
      console.error("Erro ao criar usuário:", error);
      showMessage(
        "error",
        error instanceof Error ? error.message : "Não foi possível criar o usuário.",
      );
    } finally {
      setActionLoading(false);
    }
  };

  const startEditingUser = (userProfile: UserProfile) => {
    resetCreateForm();
    setEditingUser(userProfile);
    setEditUserUsername(userProfile.username);
    setEditUserEmail(userProfile.email);
    setEditUserPassword("");
    setEditUserPasswordVisible(false);
    setEditUserRole(userProfile.role);
  };

  const handleUpdateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;

    const trimmedUsername = editUserUsername.trim();
    const trimmedEmail = editUserEmail.trim();

    if (!trimmedUsername) {
      showMessage("error", "Informe um nome de usuário.");
      return;
    }

    if (!trimmedEmail) {
      showMessage("error", "Informe um e-mail válido.");
      return;
    }

    if (editUserPassword && editUserPassword.length < 6) {
      showMessage("error", "A senha deve ter pelo menos 6 caracteres");
      return;
    }

    setActionLoading(true);

    try {
      await updateUser({
        userId: editingUser.id,
        updates: {
          username: trimmedUsername,
          email: trimmedEmail,
          role: editUserRole,
          password: editUserPassword || undefined,
        },
      });

      showMessage("success", "Usuário atualizado com sucesso.");
      resetEditForm();

      const currentProfileId = user?.id;
      if (currentProfileId && editingUser.id === currentProfileId) {
        await refreshProfile();
      }

      await loadUsers();
    } catch (error: unknown) {
      console.error("Erro ao atualizar usuário:", error);
      showMessage(
        "error",
        error instanceof Error ? error.message : "Não foi possível atualizar o usuário.",
      );
    } finally {
      setActionLoading(false);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    const confirmed = await requestConfirmation({
      title: "Excluir usuário",
      description:
        "Tem certeza que deseja excluir este usuário? Esta ação não pode ser desfeita.",
      confirmLabel: "Excluir usuário",
      cancelLabel: "Cancelar",
      tone: "danger",
    });

    if (!confirmed) return;

    setActionLoading(true);
    try {
      await deleteUser(userId);

      showMessage("success", "Usuário excluído com sucesso.");
      await loadUsers();
    } catch (error: unknown) {
      console.error("Erro ao excluir usuário:", error);
      showMessage(
        "error",
        error instanceof Error ? error.message : "Não foi possível excluir o usuário.",
      );
    } finally {
      setActionLoading(false);
    }
  };

  const hasUsersSnapshot = users.length > 0;
  const emptyUsersMessage = usersLoadError
    ? "A lista de usuários não pôde ser carregada."
    : searchTerm.trim() || profileFilter !== "all"
      ? "Nenhum usuário encontrado para esta busca."
      : "Nenhum usuário cadastrado";
  const currentUserManagementId = user?.id ?? null;

  if (!canManageUsers) {
    return (
      <Alert tone="danger" className="p-6 text-center">
        <AlertCircle className="mx-auto mb-3 h-10 w-10" />
        <Heading level={3} className="text-lg font-semibold">Acesso restrito</Heading>
        <Text className="mt-2 text-sm">
          Seu perfil não possui permissão para gerenciar usuários do sistema.
        </Text>
      </Alert>
    );
  }

  return (
    <PanelAdaptiveLoadingFrame
      placeholder={<UsersSkeleton />}
      loading={loading}
      label="Carregando usuários"
      hasContent={hasUsersSnapshot}

      overlayLabel="Atualizando usuários..."
      stageClassName="min-h-[420px]"
    >
      <div className="kds-settings-users kds-settings-content">
        {usersLoadError ? (
          <Alert
            tone="danger"
            title="Não foi possível carregar os usuários."
            action={
              <Button variant="secondary" size="sm" onClick={() => void loadUsers()}>
                <RefreshCw className="kds-control-icon" />
                <span>Tentar novamente</span>
              </Button>
            }
          >
            Verifique sua conexão ou sessão. Os usuários já carregados continuam preservados.
          </Alert>
        ) : null}

        <div className="kds-settings-metrics" aria-label="Resumo dos usuários">
          <KpiCard title="Usuários cadastrados" value={usersLoadError ? "—" : String(users.length)} icon={<Users aria-hidden="true" />} />
          <KpiCard title="Perfis atribuídos" value={usersLoadError ? "—" : String(new Set(users.map(item => item.role)).size)} icon={<Shield aria-hidden="true" />} />
          <KpiCard title="Perfis disponíveis" value={accessProfiles.length ? String(accessProfiles.length) : "—"} icon={<Shield aria-hidden="true" />} />
        </div>
        <Surface padding="sm" className="kds-settings-users-toolbar flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="w-full min-w-0 sm:flex-1">
            <Input
              type="search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              leftIcon={Search}
              aria-label="Buscar por usuário, e-mail ou perfil"
              placeholder="Buscar por usuário, e-mail ou perfil"
            />
          </div>
          <FilterSelect value={profileFilter} onChange={setProfileFilter} options={[{ value: "all", label: "Todos os perfis" }, ...profileOptions]} placeholder="Todos os perfis" includePlaceholderOption={false} neutralValues={["all"]} aria-label="Filtrar por perfil" />
          <Text className="shrink-0 kds-settings-result-count" role="status">
            {filteredUsers.length} {filteredUsers.length === 1 ? "usuário" : "usuários"}
          </Text>
        </Surface>


        <div className="space-y-3">

          <div className="hidden lg:block">
            <Table size="sm" stickyHeader className="min-w-[720px]" columnWidths={['43%', '25%', '17%', '15%']}>
              <TableHeader>
                <TableRow>
                  <SortableTableHead label="Usuário" sortDirection={sorting.key === "username" ? sorting.direction : null} onSort={() => sortBy("username")} />
                  <SortableTableHead label="Perfil de acesso" sortDirection={sorting.key === "role" ? sorting.direction : null} onSort={() => sortBy("role")} />
                  <SortableTableHead label="Criado em" sortDirection={sorting.key === "created_at" ? sorting.direction : null} onSort={() => sortBy("created_at")} />
                  <TableHead align="right">Ações</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredUsers.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="py-12 text-center text-[var(--text-muted)]">
                      {emptyUsersMessage}
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedUsers.map((userProfile) => {
                    const profile = profileBySlug.get(userProfile.role);
                    const profileLabel = formatProfileLabel(userProfile.role, profile?.name);
                    const isCurrentUser = userProfile.id === currentUserManagementId;

                    return (
                      <TableRow key={userProfile.id} className="align-middle">
                        <TableCell className="min-w-64">
                          <div className="flex items-center gap-3">
                            <div className="min-w-0">
                              <span className="kds-record-row-name block truncate">@{userProfile.username}</span>
                              <span className="kds-record-row-secondary block truncate">{userProfile.email}</span>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge tone={isCurrentUser ? "gold" : "neutral"}>{profileLabel || userProfile.role}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{new Date(userProfile.created_at).toLocaleDateString("pt-BR")}</TableCell>
                        <TableCell align="right">
                          <ButtonGroup size="md" aria-label="Ações do usuário">
                            <IconButton type="button" onClick={() => startEditingUser(userProfile)} disabled={actionLoading} variant="icon" title="Editar usuário" aria-label={`Editar ${userProfile.username}`} size="md"><Pencil aria-hidden="true" /></IconButton>
                            {!isCurrentUser && <IconButton type="button" onClick={() => void handleDeleteUser(userProfile.id)} disabled={actionLoading} variant="danger" title="Excluir usuário" aria-label={`Excluir ${userProfile.username}`} size="md"><Trash2 aria-hidden="true" /></IconButton>}
                          </ButtonGroup>
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>

          <div className="space-y-3 lg:hidden">
            {filteredUsers.length === 0 ? (
              <Card variant="default" padding="md" className="py-12 text-center">
                <Users className="mx-auto mb-4 h-12 w-12 text-[color:var(--text-muted)] opacity-40" />
                <Text className="text-[color:var(--text-muted)]">
                  {emptyUsersMessage}
                </Text>
              </Card>
            ) : (
              sortedUsers.map((userProfile) => {
                const profile = profileBySlug.get(userProfile.role);
                const profileLabel = formatProfileLabel(
                  userProfile.role,
                  profile?.name,
                );
                const isCurrentUser = userProfile.id === currentUserManagementId;
                return (
                  <Card
                    key={userProfile.id}
                    className="flex flex-col gap-3"
                    variant="default"
                    padding="sm"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="min-w-0">
                        <Text className="break-words font-medium text-[color:var(--text-primary)]">
                          @{userProfile.username}
                        </Text>
                        <Text className="break-words text-sm text-[color:var(--text-muted)] [overflow-wrap:anywhere]">
                          {userProfile.email}
                        </Text>
                        <div className="mt-1">
                          <Badge tone={isCurrentUser ? "gold" : "neutral"}>
                            {profileLabel || userProfile.role}
                          </Badge>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
                      {isCurrentUser ? (
                        <Text className="text-sm italic text-[color:var(--text-muted)]">Você</Text>
                      ) : <span aria-hidden="true" />}
                      <ButtonGroup aria-label={`Ações de ${userProfile.username}`}>
                        <IconButton
                          type="button"
                          onClick={() => startEditingUser(userProfile)}
                          disabled={actionLoading}
                          variant="icon"
                          title="Editar usuário"
                          size="md"
                          aria-label={`Editar ${userProfile.username}`}
                        >
                          <Pencil aria-hidden="true" />
                        </IconButton>
                        {!isCurrentUser ? (
                          <IconButton
                            type="button"
                            onClick={() => void handleDeleteUser(userProfile.id)}
                            disabled={actionLoading}
                            variant="danger"
                            title="Excluir usuário"
                            size="md"
                            aria-label={`Excluir ${userProfile.username}`}
                          >
                            <Trash2 aria-hidden="true" />
                          </IconButton>
                        ) : null}
                      </ButtonGroup>
                    </div>
                  </Card>
                );
              })
            )}
          </div>
        </div>

        <Dialog open={createDialogOpen} onOpenChange={(open) => !open && resetCreateForm()} size="md" className="kds-crm-dialog kds-settings-dialog">
          <DialogHeader onClose={resetCreateForm}>
            <div className="kds-dialog-eyebrow">Usuários</div>
            <DialogTitle>Novo usuário</DialogTitle>
            <DialogDescription>Crie um novo usuário e associe a um perfil dinâmico de acesso.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateUser} className="flex min-h-0 flex-1 flex-col">
            <DialogBody>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Usuário">
                  <Input
                    type="text"
                    value={newUserUsername}
                    onChange={(e) => setNewUserUsername(e.target.value)}
                    required
                    placeholder="nome.usuario"
                  />
                </Field>

                <Field label="E-mail">
                  <Input
                    type="email"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    required
                    placeholder="usuario@email.com"
                  />
                </Field>

                <Field label="Senha">
                  <Input
                    type={newUserPasswordVisible ? "text" : "password"}
                    autoComplete="new-password"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    required
                    minLength={6}
                    placeholder="Digite uma senha temporária"
                    action={
                      <IconButton
                        type="button"
                        size="sm"
                        aria-label={newUserPasswordVisible ? "Ocultar senha" : "Mostrar senha"}
                        aria-pressed={newUserPasswordVisible}
                        onClick={() => setNewUserPasswordVisible((visible) => !visible)}
                      >
                        {newUserPasswordVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                      </IconButton>
                    }
                  />
                </Field>

                <Field label="Perfil">
                  <FilterSelect
                    icon={Shield}
                    value={newUserRole}
                    onChange={setNewUserRole}
                    placeholder="Selecione um perfil"
                    includePlaceholderOption={false}
                    options={profileOptions}
                  />
                </Field>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" onClick={resetCreateForm} variant="secondary">
                Cancelar
              </Button>
              <Button type="submit" disabled={actionLoading} loading={actionLoading}>
                {actionLoading ? "Criando..." : "Criar usuário"}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
        <Dialog open={Boolean(editingUser)} onOpenChange={(open) => !open && resetEditForm()} size="md" className="kds-crm-dialog kds-settings-dialog">
          <DialogHeader onClose={resetEditForm}>
            <div className="kds-dialog-eyebrow">Usuários</div>
            <DialogTitle>Editar usuário</DialogTitle>
            <DialogDescription>Atualize os dados e o perfil de acesso do usuário.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUpdateUser} className="flex min-h-0 flex-1 flex-col">
            <DialogBody>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field label="Usuário">
                  <Input
                    type="text"
                    value={editUserUsername}
                    onChange={(e) => setEditUserUsername(e.target.value)}
                    required
                    placeholder="nome.usuario"
                  />
                </Field>

                <Field label="E-mail">
                  <Input
                    type="email"
                    value={editUserEmail}
                    onChange={(e) => setEditUserEmail(e.target.value)}
                    required
                    placeholder="usuario@email.com"
                  />
                </Field>

                <Field
                  label="Nova senha"
                  description="Deixe em branco para manter a senha atual."
                >
                  <Input
                    type={editUserPasswordVisible ? "text" : "password"}
                    autoComplete="new-password"
                    value={editUserPassword}
                    onChange={(e) => setEditUserPassword(e.target.value)}
                    minLength={6}
                    placeholder="Deixe em branco para manter"
                    action={
                      <IconButton
                        type="button"
                        size="sm"
                        aria-label={editUserPasswordVisible ? "Ocultar senha" : "Mostrar senha"}
                        aria-pressed={editUserPasswordVisible}
                        onClick={() => setEditUserPasswordVisible((visible) => !visible)}
                      >
                        {editUserPasswordVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                      </IconButton>
                    }
                  />
                </Field>

                <Field label="Perfil">
                  <FilterSelect
                    icon={Shield}
                    value={editUserRole}
                    onChange={setEditUserRole}
                    placeholder="Selecione um perfil"
                    includePlaceholderOption={false}
                    options={profileOptions}
                  />
                </Field>
              </div>
            </DialogBody>
            <DialogFooter>
              <Button type="button" onClick={resetEditForm} variant="secondary">
                Cancelar
              </Button>
              <Button type="submit" disabled={actionLoading} variant="warning" loading={actionLoading}>
                {actionLoading ? "Salvando..." : "Salvar alterações"}
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
        {ConfirmationDialog}
      </div>
    </PanelAdaptiveLoadingFrame>
  );
}
