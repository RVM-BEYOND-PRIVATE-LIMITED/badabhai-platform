import '../../features/job_search/domain/job_search_item.dart';
import '../../features/swipe/domain/job_detail.dart';
import 'api_client.dart';

/// A no-network [ApiClient] for UI development.
///
/// Selected by `createApiClient` when `--dart-define=USE_MOCKS=true`
/// (see lib/core/config/app_config.dart). It extends [ApiClient] with a
/// `mock://local` base URL and OVERRIDES EVERY public network method to return
/// canned data after a short delay (so loading states still render). It NEVER
/// calls `super` and NEVER touches HTTP — no request can leave the device.
///
/// PII-FREE BY CONTRACT (CLAUDE.md §2, invariant 2): every id is an obviously
/// fake `mock-*` sentinel and every job/resume string is generic — no real
/// phone, name, employer, or address ever reaches app state or logs.
///
/// MAINTENANCE: any NEW public network method added to [ApiClient] MUST get a
/// matching override here — otherwise mock mode would silently fall through to
/// the real implementation and hit the network.
class MockApiClient extends ApiClient {
  MockApiClient() : super(baseUrl: 'mock://local');

  /// Canned latency so the real loading states still show in mock mode.
  static const Duration _latency = Duration(milliseconds: 300);

  /// Rotates the canned assistant turns so chat feels live across messages.
  int _chatTurn = 0;

  Future<void> _delay() => Future<void>.delayed(_latency);

  @override
  Future<void> acceptConsent({
    required String authToken,
    required List<String> purposes,
    required bool age18Plus,
    String consentVersion = kConsentVersion,
  }) async {
    await _delay();
  }

  @override
  Future<void> withdrawConsent({required String authToken}) async {
    // Canned success — mirrors POST /consent/withdraw → 200 { ok: true }. The
    // real endpoint revokes every session; the mock walkthrough leaves the
    // hard-logout to the caller (AuthSessionManager) exactly as the live path.
    await _delay();
  }

  /// Canned employer-contact consent state (#1630): the worker is contactable,
  /// so the mock switch starts ON; `withdrawEmployerContact` flips it OFF and
  /// `grantEmployerContact` back ON (session-local, like the rest of mock mode).
  bool _mockEmployerContact = true;

  /// Canned E4 match skills (#1828): session-local on/off state so the toggle
  /// screen can be walked end to end in mock mode. Labels are placeholders for
  /// the server's checked-in copy.
  final Map<String, MatchSkillDto> _mockMatchSkills = <String, MatchSkillDto>{
    for (final MatchSkillDto s in const <MatchSkillDto>[
      MatchSkillDto(skillId: 'mskill_cnc_turner', label: 'CNC Turner', wants: true),
      MatchSkillDto(skillId: 'mskill_vmc_operator', label: 'VMC Operator', wants: true),
      MatchSkillDto(skillId: 'mskill_fitter', label: 'Fitter', wants: false),
    ])
      s.skillId: s,
  };

  @override
  Future<List<MatchSkillDto>> getMatchSkills({required String authToken}) async {
    await _delay();
    // Sorted by id, as the real list is.
    return (_mockMatchSkills.values.toList()
          ..sort((MatchSkillDto a, MatchSkillDto b) =>
              a.skillId.compareTo(b.skillId)))
        .toList(growable: false);
  }

  @override
  Future<MatchSkillDto> setMatchSkillWants({
    required String skillId,
    required bool wants,
    required String authToken,
  }) async {
    await _delay();
    final MatchSkillDto? held = _mockMatchSkills[skillId];
    if (held == null) throw ApiException(404, 'match skill not held');
    _mockMatchSkills[skillId] =
        MatchSkillDto(skillId: skillId, label: held.label, wants: wants);
    return MatchSkillDto(skillId: skillId, label: '', wants: wants);
  }

  /// Mirrors the REAL server, not its docs: every held row is re-stamped off
  /// and counted, already-off rows included (#1850).
  @override
  Future<int> clearAllMatchSkills({required String authToken}) async {
    await _delay();
    for (final MatchSkillDto s in _mockMatchSkills.values.toList()) {
      _mockMatchSkills[s.skillId] =
          MatchSkillDto(skillId: s.skillId, label: s.label, wants: false);
    }
    return _mockMatchSkills.length;
  }

  @override
  Future<ConsentStateDto> getConsentState({required String authToken}) async {
    await _delay();
    return ConsentStateDto(
      consentId: 'mock-consent-0001',
      consentVersion: kConsentVersion,
      acceptedAt: DateTime.fromMillisecondsSinceEpoch(0).toIso8601String(),
      purposes: <String>[
        'profiling',
        'resume_generation',
        'voice_processing',
        if (_mockEmployerContact) ...<String>[
          'employer_sharing',
          'employer_messaging',
        ],
      ],
    );
  }

  @override
  Future<EmployerContactWithdrawDto> withdrawEmployerContact({
    required String authToken,
  }) async {
    await _delay();
    final bool wasOn = _mockEmployerContact;
    _mockEmployerContact = false;
    return EmployerContactWithdrawDto(
      ok: true,
      consentId: wasOn ? 'mock-consent-0002' : null,
      withdrawn: wasOn
          ? const <String>['employer_sharing', 'employer_messaging']
          : const <String>[],
    );
  }

  @override
  Future<EmployerContactGrantDto> grantEmployerContact({
    required String authToken,
    String consentVersion = kConsentVersion,
  }) async {
    await _delay();
    final bool wasOff = !_mockEmployerContact;
    _mockEmployerContact = true;
    return EmployerContactGrantDto(
      ok: true,
      consentId: wasOff ? 'mock-consent-0003' : null,
      granted: wasOff
          ? const <String>['employer_sharing', 'employer_messaging']
          : const <String>[],
    );
  }

  /// Canned notice facts (#2753 item 13). The version matches the app's
  /// compiled one, and `notice_url` is null — the published URL is a deployment
  /// setting, and the screen must draw no link while it is unset.
  @override
  Future<ConsentNoticeDto> getConsentNotice({required String authToken}) async {
    await _delay();
    return const ConsentNoticeDto(
      version: kConsentVersion,
      employerContactVersions: <String>[kConsentVersion],
      noticeUrl: null,
    );
  }

  /// Canned search-visibility state (#2753 item 6), session-local so the mock
  /// switch can be walked end to end. `SEARCH_EXIT_ENABLED` is ON in mock mode.
  bool _mockSearchVisible = true;

  @override
  Future<SearchVisibilityDto> getSearchVisibility({
    required String authToken,
  }) async {
    await _delay();
    return SearchVisibilityDto(
      visible: _mockSearchVisible,
      hiddenSince: _mockSearchVisible
          ? null
          : DateTime.fromMillisecondsSinceEpoch(0).toIso8601String(),
    );
  }

  @override
  Future<SearchVisibilityDto> setSearchVisibility({
    required String authToken,
    required bool visible,
  }) async {
    await _delay();
    _mockSearchVisible = visible;
    return SearchVisibilityDto(
      visible: _mockSearchVisible,
      hiddenSince: _mockSearchVisible
          ? null
          : DateTime.fromMillisecondsSinceEpoch(0).toIso8601String(),
    );
  }

  /// Canned monthly-check state (#2753 item 5), session-local so the card can
  /// be walked end to end in mock mode. Not due by default, so router and
  /// widget tests that land on the shell are not interrupted by a prompt.
  bool _mockStillLookingDue = false;
  bool _mockNotRecentlyActive = false;
  bool _mockAvailabilityNeedsAnswer = false;
  final String _mockStillLookingLastActive =
      DateTime.now().toIso8601String().substring(0, 10);

  @override
  Future<StillLookingDto> getStillLooking({required String authToken}) async {
    await _delay();
    return _mockStillLooking;
  }

  @override
  Future<StillLookingDto> answerStillLooking({
    required String authToken,
    required String answer,
  }) async {
    await _delay();
    _mockStillLookingDue = false;
    _mockAvailabilityNeedsAnswer = false;
    // The server's own rule (#2753 item 5): "yes" clears the inactivity mark
    // and brings him back into search; "not_now" leaves him out of search, so
    // the mark no longer applies; "hired" is reported only.
    if (answer == 'yes') {
      _mockNotRecentlyActive = false;
      _mockSearchVisible = true;
    }
    if (answer == 'not_now') _mockSearchVisible = false;
    return _mockStillLooking;
  }

  StillLookingDto get _mockStillLooking => StillLookingDto(
        due: _mockStillLookingDue,
        checkId: _mockStillLookingDue ? 'mock-still-looking-check' : null,
        availabilityNeedsAnswer: _mockAvailabilityNeedsAnswer,
        lastActiveOn: _mockStillLookingLastActive,
        notRecentlyActive: _mockNotRecentlyActive,
      );

  /// Canned helper name (#2753 item 12). The real route is OFF by default, so
  /// the mock answers the switch-off case (`null`) — exactly what the screen
  /// must render, and its copy is not approved yet either.
  @override
  Future<String?> lookupReferralHelperName({required String code}) async {
    await _delay();
    return null;
  }

  /// No `openingText`, deliberately. Returning one here would be a THIRD copy of
  /// the opener copy (after `question_bank.py` and the client const) with nothing
  /// keeping the three in step. Null makes the bloc render `kChatOpeningText`,
  /// which is the single client-side copy — so demo mode and a
  /// flag-off/AI-service-down live session show exactly the same first bubble.
  @override
  Future<ChatSessionStart> startSession({
    required String authToken,
    bool redo = false,
  }) async {
    await _delay();
    return const ChatSessionStart(sessionId: 'mock-session-0001');
  }

  /// No prior transcript in mock mode: each demo session starts fresh, so
  /// hydration (#502) is a no-op and the bloc keeps its canned opener. Returning
  /// `[]` keeps the mock walkable offline while exercising the same code path.
  @override
  Future<List<SessionMessage>> listSessionMessages({
    required String sessionId,
    required String authToken,
  }) async {
    await _delay();
    return const <SessionMessage>[];
  }

  @override
  Future<ChatReply> sendMessage({
    required String sessionId,
    required String authToken,
    required String text,
    String? submissionId,
    String? answerSource,
  }) async {
    await _delay();
    final _CannedTurn turn = _cannedTurns[_chatTurn % _cannedTurns.length];
    _chatTurn++;
    return ChatReply(
      reply: turn.reply,
      blocked: false,
      isMock: true,
      suggestedFollowups: turn.followups,
      extractionReady: turn.extractionReady,
      answerType: turn.answerType,
    );
  }

  @override
  Future<String> extractProfile({
    required String authToken,
    String? sessionId,
  }) async {
    await _delay();
    return 'mock-profile-0001';
  }

  @override
  Future<EnqueueResult> enqueueProfileExtraction({
    required String authToken,
    String? sessionId,
  }) async {
    await _delay();
    return EnqueueResult(aiJobId: 'mock-job-0001', status: 'queued');
  }

  @override
  Future<AiJob> getAiJob(String aiJobId, {required String authToken}) async {
    await _delay();
    return const AiJob(
      status: 'completed',
      profileId: 'mock-profile-0001',
    );
  }

  @override
  Future<String> awaitProfileId(
    String aiJobId, {
    required String authToken,
    // Mirrors the real client's default rather than repeating the old literal
    // 40. Unused here (the mock resolves immediately), but a stale copy of a
    // budget that has moved is exactly how the two drift back apart.
    int maxAttempts = kProfileExtractPollMaxAttempts,
    Duration pollInterval = kAiJobPollInterval,
  }) async {
    await _delay();
    return 'mock-profile-0001';
  }

  @override
  Future<String?> confirmProfile({
    required String authToken,
    required String profileId,
  }) async {
    await _delay();
    // No road signal in mock mode: null keeps the caller on today's
    // GET /profiling/form probe fallback, exactly as an older server would.
    return null;
  }

  @override
  Future<CorrectionsApplied> postProfileCorrections({
    required String authToken,
    required String profileId,
    required String sessionId,
    required List<ExtractedCorrection> corrections,
  }) async {
    // #1595 — canned acceptance so the review screen renders in mock mode:
    // every entry applies, and the count ticks by the batch size. Cap and
    // deferral states are cubit-level branches, covered by unit tests with a
    // throwing double — the mock never needs to invent a 409.
    await _delay();
    return CorrectionsApplied(
      profileId: profileId,
      correctionsApplied: corrections.length,
      correctionCount: corrections.length,
    );
  }

  /// #1596 — the skill catalogue, canned from `@badabhai/taxonomy`'s `SKILLS`
  /// (ids + names verbatim, taxonomy order) so the review picker renders and
  /// sends ids the real correction contract would accept. Static vocabulary.
  @override
  Future<List<CatalogueOptionDto>> getSkillOptions({
    required String authToken,
  }) async {
    await _delay();
    return const <CatalogueOptionDto>[
      CatalogueOptionDto(id: 'skill_gdt_reading', label: 'GD&T / drawing reading'),
      CatalogueOptionDto(
          id: 'skill_tool_offset_setting', label: 'Tool offset setting'),
      CatalogueOptionDto(
          id: 'skill_program_editing', label: 'Program editing (G & M codes)'),
      CatalogueOptionDto(id: 'skill_fanuc', label: 'Fanuc control operation'),
      CatalogueOptionDto(
          id: 'skill_siemens', label: 'Siemens control operation'),
      CatalogueOptionDto(
          id: 'skill_mitsubishi', label: 'Mitsubishi control operation'),
      CatalogueOptionDto(
          id: 'skill_measuring_instruments',
          label: 'Micrometer / Vernier / gauge usage'),
      CatalogueOptionDto(id: 'skill_fixture_setup', label: 'Fixture / job setup'),
      CatalogueOptionDto(
          id: 'skill_cam_software', label: 'CAM software (Mastercam/Fusion/etc.)'),
    ];
  }

  /// #1596 — the machine catalogue, canned from `MACHINES` the same way.
  @override
  Future<List<CatalogueOptionDto>> getMachineOptions({
    required String authToken,
  }) async {
    await _delay();
    return const <CatalogueOptionDto>[
      CatalogueOptionDto(
          id: 'mach_cnc_lathe', label: 'CNC Lathe / Turning Center'),
      CatalogueOptionDto(
          id: 'mach_vmc', label: 'Vertical Machining Center (VMC)'),
      CatalogueOptionDto(
          id: 'mach_hmc', label: 'Horizontal Machining Center (HMC)'),
      CatalogueOptionDto(id: 'mach_cnc_grinder', label: 'CNC Grinder'),
      CatalogueOptionDto(
          id: 'mach_cylindrical_grinder', label: 'Cylindrical Grinder'),
      CatalogueOptionDto(
          id: 'mach_pipe_threading', label: 'Pipe Threading Machine'),
      CatalogueOptionDto(id: 'mach_pipe_bending', label: 'Pipe Bending Machine'),
      CatalogueOptionDto(id: 'mach_circular_saw', label: 'Circular Saw'),
      CatalogueOptionDto(id: 'mach_planer', label: 'Planer'),
      CatalogueOptionDto(id: 'mach_router', label: 'Router'),
      CatalogueOptionDto(id: 'mach_sander', label: 'Sander'),
    ];
  }

  @override
  Future<void> updateName({
    required String fullName,
    required String authToken,
    String? city,
    String? state,
  }) async {
    // No-op: never stores, echoes, or logs the name/location (PII-free by
    // construction).
    await _delay();
  }

  @override
  Future<void> submitFeedback({
    required String authToken,
    required String message,
    String? category,
    String? screen,
    List<String>? attachmentPaths,
  }) async {
    // No-op: canned success so the feedback flow is walkable in mock mode. The
    // attachment_paths (if any) are already "uploaded" via the canned mint below.
    await _delay();
  }

  @override
  Future<PhotoUploadTicket> mintFeedbackAttachmentUploadUrl({
    required String authToken,
  }) async {
    await _delay();
    // Mirrors the real shape (`feedback-attachments/<workerId>/<uuid>.jpg`) with
    // obviously-fake sentinels. The upload_url is never PUT to in mock mode — the
    // MockFeedbackAttachmentUploader skips it and returns its own canned path.
    return const PhotoUploadTicket(
      storagePath: 'feedback-attachments/mock-worker/mock-feedback-0001.jpg',
      uploadUrl: 'https://mock.local/signed-upload/mock-feedback-0001.jpg',
      expiresInSeconds: 7200,
    );
  }

  @override
  Future<ResumeFieldsDto> getResumeFields({required String authToken}) async {
    await _delay();
    // Canned safe fields so the edit screen renders in mock mode. has_photo
    // reflects the session-local mock photo state (ADR-0032).
    return ResumeFieldsDto(
      fullName: 'Ramesh Kumar',
      showPhoto: true,
      nightShiftReady: false,
      hasPhoto: _mockHasPhoto,
    );
  }

  @override
  Future<void> updateResumePrefs({
    required bool showPhoto,
    required bool nightShiftReady,
    required String authToken,
  }) async {
    // No-op: nothing is persisted in mock mode.
    await _delay();
  }

  @override
  Future<WorkPrefOptionsDto> getWorkPreferenceOptions({
    required String authToken,
  }) async {
    // Canned chip vocabulary so the finishing form renders in mock mode (#1296).
    await _delay();
    return const WorkPrefOptionsDto(
      languages: <String, String>{
        'hindi': 'Hindi',
        'haryanvi': 'Haryanvi',
        'punjabi': 'Punjabi',
        'english': 'English',
        'bhojpuri': 'Bhojpuri',
      },
      documentsReady: <String, String>{
        'aadhaar': 'Aadhaar',
        'pan': 'PAN card',
        'bank_account': 'Bank account',
        'uan_pf': 'UAN / PF',
        'iti_certificate': 'ITI certificate',
        'driving_licence': 'Driving licence',
      },
      jobType: <String, String>{
        'permanent': 'Permanent',
        'contract': 'Contract',
        'temporary': 'Temporary',
      },
      shift: <String, String>{
        'day': 'Day',
        'night': 'Night',
        'rotational': 'Rotational',
        'any': 'Any',
      },
      // A representative slice of the real gazetteer (#1406/#1410's
      // `worker-cities.catalogue.ts`), canned here so the city
      // auto-suggest is testable in mock mode with no backend running.
      // `updateWorkPreferences` below is a no-op, so there is no server
      // validator for the mock path to match exactly — this only needs
      // to exercise the CLIENT's own resolve/suggest/error logic.
      cities: <CityOptionDto>[
        CityOptionDto(value: 'Chandigarh', aliases: <String>[]),
        CityOptionDto(value: 'Chennai', aliases: <String>[]),
        CityOptionDto(value: 'Delhi', aliases: <String>['dilli', 'dilly']),
        CityOptionDto(value: 'Faridabad', aliases: <String>[]),
        CityOptionDto(
            value: 'Bangalore', aliases: <String>['banglore', 'bengaluru']),
        CityOptionDto(value: 'Greater Noida', aliases: <String>[]),
        CityOptionDto(
            value: 'Gurugram', aliases: <String>['gurgaon', 'gudgaon']),
        CityOptionDto(value: 'Hyderabad', aliases: <String>[]),
        CityOptionDto(value: 'Jaipur', aliases: <String>[]),
        CityOptionDto(value: 'Kolkata', aliases: <String>['calcutta']),
        CityOptionDto(value: 'Kota', aliases: <String>[]),
        CityOptionDto(value: 'Mumbai', aliases: <String>['bombay']),
        CityOptionDto(value: 'Neemrana', aliases: <String>[]),
        CityOptionDto(value: 'New Delhi', aliases: <String>[]),
        CityOptionDto(value: 'Noida', aliases: <String>[]),
        CityOptionDto(value: 'Pune', aliases: <String>['poona']),
      ],
      // The server's `AVAILABILITY_STATUSES_V2` (the #2753 item 3 answers),
      // verbatim and in its order, so the profile-edit chips send only slugs
      // the real PUT accepts. A server with the switch OFF serves the first
      // set; the client renders whatever it is handed either way.
      availabilityStatus: <String, String>{
        'join_now': 'Can join now',
        'in_15_days': 'Can join in 15 days',
        'in_30_days': 'Can join in 30 days',
        'working_open': 'Working, open to a better offer',
      },
    );
  }

  /// THE THREE MARKER PAGES' STORED RECORDS, IN MEMORY (#1710).
  ///
  /// These used to be write-only no-ops, which was harmless while nothing read
  /// them back. Since #1710 every marker page PREFILLS from its `GET` before it
  /// draws, so a mock that answered nothing would either reach the network
  /// (this class extends the real [ApiClient]) or show a blank page — and mock
  /// mode would demonstrate exactly the bug the issue is about. They persist
  /// for the life of the process; nothing reaches disk.
  final List<Map<String, dynamic>> _employments = <Map<String, dynamic>>[];
  final Map<String, dynamic> _workPreferences = <String, dynamic>{};

  @override
  Future<MyEmploymentDto> getMyEmployment({required String authToken}) async {
    await _delay();
    return MyEmploymentDto.fromJson(<String, dynamic>{
      'employments': <Map<String, dynamic>>[
        for (int i = 0; i < _employments.length; i++)
          _storedEmploymentAsView(_employments[i], i),
      ],
      'unreadable_count': 0,
      'employment_suggestions': _kMockEmploymentSuggestions,
    });
  }

  /// #1516 — the server's unconfirmed jobs, in its shape and order (résumé
  /// first, then chat). STATIC, and NOT removed once saved, exactly like the
  /// real route: it re-offers every suggestion on every read, so mock mode
  /// exercises the page's own "already a card" filter. A résumé one carries a
  /// company and no dates; a chat one never carries a company.
  static const List<Map<String, dynamic>> _kMockEmploymentSuggestions =
      <Map<String, dynamic>>[
    <String, dynamic>{
      'source': 'resume',
      'values': <String, dynamic>{
        'employer_name': 'Sandhar Technologies',
        'employer_city': null,
        'role_label': 'CNC Operator',
        'start_ym': null,
        'end_ym': null,
        'work_done': null,
      },
    },
    <String, dynamic>{
      'source': 'chat',
      'values': <String, dynamic>{
        'employer_name': null,
        'employer_city': null,
        'role_label': 'VMC Setter',
        'start_ym': null,
        'end_ym': null,
        'work_done':
            'Program load karke job setting karte the aur pehla piece check karte the',
      },
    },
  ];

  /// One saved PUT entry rendered back in the GET's own shape, so mock mode
  /// round-trips through the SAME projection rule the real client implements
  /// rather than a shortcut only mock mode would ever exercise.
  static Map<String, dynamic> _storedEmploymentAsView(
    Map<String, dynamic> put,
    int index,
  ) {
    final Object? roles = put['roles'];
    return <String, dynamic>{
      'employment_id': 'mock-emp-$index',
      'employer_name': put['employer_name'],
      'employer_city': put['employer_city'],
      'employer_state': put['employer_state'],
      'start_ym': put['start_ym'],
      'end_ym': put['end_ym'],
      'roles': roles is List
          ? roles
          : <Map<String, dynamic>>[
              <String, dynamic>{
                'role_label': put['role_label'],
                'start_ym': put['start_ym'],
                'end_ym': put['end_ym'],
                'work_done': put['work_done'],
                'work_done_voice_note_id': put['work_done_voice_note_id'],
                'description_source': null,
              },
            ],
    };
  }

  @override
  Future<void> updateEmployment({
    required List<Map<String, dynamic>> employments,
    required String authToken,
    int? expectedExistingCount,
  }) async {
    await _delay();
    // THE 409 IS REAL HERE TOO. A mock that always accepted the write would
    // let the stale-prefill path ship untested through every mock-mode run.
    if (expectedExistingCount != null &&
        expectedExistingCount != _employments.length) {
      throw ApiException(
        409,
        'work history changed since it was loaded; reload and retry',
      );
    }
    _employments
      ..clear()
      ..addAll(employments);
  }

  /// The qualifications page's stored rows (#1710). Mock mode never overrode
  /// this endpoint at all before, which was survivable while nothing read it;
  /// now that the page prefills, an un-mocked read would reach the network on
  /// every form load and fail the whole form.
  final Map<String, dynamic> _qualifications = <String, dynamic>{};

  @override
  Future<MyQualificationsDto> getMyQualifications({
    required String authToken,
  }) async {
    await _delay();
    return MyQualificationsDto.fromJson(<String, dynamic>{
      'certificates': _qualifications['certificates'] ?? <dynamic>[],
      'educations': _qualifications['educations'] ?? <dynamic>[],
      'trainings': _qualifications['trainings'] ?? <dynamic>[],
      'partial': <String>[],
    });
  }

  @override
  Future<void> updateQualifications({
    required Map<String, dynamic> fields,
    required String authToken,
  }) async {
    await _delay();
    // TRI-STATE, mirrored: a key ABSENT from the body leaves that half's
    // stored rows alone; a present list replaces them (`[]` clears).
    fields.forEach((String name, dynamic value) {
      _qualifications[name] = value;
    });
  }

  @override
  Future<WorkPreferencesDto> getWorkPreferences({
    required String authToken,
  }) async {
    await _delay();
    return WorkPreferencesDto.fromJson(<String, dynamic>{
      'values': Map<String, dynamic>.of(_workPreferences),
      'partial': <String>[],
    });
  }

  @override
  Future<void> updateWorkPreferences({
    required Map<String, dynamic> fields,
    required String authToken,
  }) async {
    await _delay();
    // MERGE, NEVER REPLACE — the endpoint's own rule: an absent key leaves the
    // stored value alone. `touched_only` is a request mode, not an answer, so
    // it is never stored.
    fields.forEach((String name, dynamic value) {
      if (name == 'touched_only') return;
      _workPreferences[name] = value;
    });
  }

  /// #1353/#1354 — PUT .../description-source. No-op: mock mode's
  /// [getResumeDocument] always answers `document: null` (see below), so there
  /// is no employment id this could ever be called against in the first place;
  /// this override exists only so mock mode never falls through to a real
  /// network call, per this file's own maintenance contract.
  @override
  Future<void> setEmploymentDescriptionSource({
    required String employmentId,
    required bool ownWords,
    required String authToken,
  }) async {
    await _delay();
  }

  /// #1492 — the answer-level twin of the route above. A no-op for the same
  /// reason: mock mode has no polish pipeline to re-source, so the only honest
  /// thing to model is the round-trip latency.
  @override
  Future<void> setAnswerTextSource({
    required String attributeKey,
    required bool ownWords,
    required String authToken,
  }) async {
    await _delay();
  }

  /// ADR-0032 mock photo state — session-local, no network, no bytes stored.
  bool _mockHasPhoto = false;

  @override
  Future<PhotoUploadTicket> requestPhotoUploadUrl({
    required String authToken,
  }) async {
    await _delay();
    return const PhotoUploadTicket(
      storagePath: 'photos/mock-worker/mock-photo-0001.jpg',
      uploadUrl: 'https://mock.local/signed-upload/mock-photo-0001.jpg',
      expiresInSeconds: 7200,
    );
  }

  @override
  Future<void> confirmPhoto({
    required String storagePath,
    required String authToken,
  }) async {
    await _delay();
    _mockHasPhoto = true;
  }

  @override
  Future<String> getMyPhotoUrl({required String authToken}) async {
    await _delay();
    if (!_mockHasPhoto) {
      throw ApiException(404, 'no photo');
    }
    // A non-network scheme on purpose (mock:// never resolves DNS): Image.network's
    // errorBuilder shows the placeholder, proving the degrade path with ZERO network
    // in mock mode (the same sentinel idiom as the mock PDF url).
    return 'mock://local/photo/mock-photo-0001.jpg';
  }

  @override
  Future<void> deleteMyPhoto({required String authToken}) async {
    await _delay();
    _mockHasPhoto = false;
  }

  @override
  Future<WorkerProfileBundle> getWorkerProfile({
    required String workerId,
    required String authToken,
  }) async {
    await _delay();
    // Mock worker always has a profile (+ a ready resume) so the Resume tab works
    // straight from login, mirroring a returning worker on the real backend.
    return WorkerProfileBundle(
      profileId: 'mock-profile-0001',
      resumeId: 'mock-resume-0001',
      resumeText: _cannedResume,
    );
  }

  @override
  Future<ResumeResult> generateResume({
    required String workerId,
    required String profileId,
    required String authToken,
  }) async {
    await _delay();
    return ResumeResult(
      resumeId: 'mock-resume-0001',
      version: 1,
      resumeText: _cannedResume,
      isMock: true,
    );
  }

  /// #1343 — GET /resume/document. `document: null` is an ORDINARY answer per
  /// the real contract (see [ApiClient.getResumeDocument]), so returning it
  /// here is not a stub gap: mock mode simply keeps exercising the existing
  /// `resume_text` rendering path (which every other mock override in this
  /// file already feeds via [_cannedResume]) rather than inventing a second,
  /// parallel canned trade-sheet document that nothing else in mock mode
  /// would keep honest.
  /// #1808 — MOCK mode has no skin store, and an optional picker must never be
  /// the thing that makes mock mode reach the network. Disabled is what every
  /// box answers today, so it is also the honest mock.
  @override
  Future<ResumeSkinState> getResumeSkin({required String authToken}) async {
    await _delay();
    return ResumeSkinState.disabled;
  }

  @override
  Future<ResumeDocumentResponse> getResumeDocument({
    required String authToken,
  }) async {
    await _delay();
    return const ResumeDocumentResponse(
      resumeId: 'mock-resume-0001',
      version: 1,
      document: null,
    );
  }

  /// #1687 — GET /resume/history. Two rows and no pending update: enough for
  /// the "Pichle resume" section to draw its current-vs-older states and its
  /// source badges offline, without inventing a third source the real server
  /// would have to keep honest.
  ///
  /// The dates are FIXED literals, not `DateTime.now()`, so mock mode renders
  /// the same thing on every run and a golden never drifts by a day.
  @override
  Future<ResumeHistory> getResumeHistory({required String authToken}) async {
    await _delay();
    return ResumeHistory(
      items: <ResumeHistoryItem>[
        ResumeHistoryItem(
          resumeId: 'mock-resume-0001',
          profileId: 'mock-profile-0001',
          source: ResumeSource.chat,
          trigger: ResumeTrigger.profileConfirmed,
          generatedAt: DateTime.utc(2026, 9, 12),
          renderStatus: 'rendered',
          renderedAt: DateTime.utc(2026, 9, 12),
          isCurrent: true,
        ),
        ResumeHistoryItem(
          resumeId: 'mock-resume-0000',
          profileId: 'mock-profile-0000',
          source: ResumeSource.form,
          trigger: ResumeTrigger.manual,
          generatedAt: DateTime.utc(2026, 8, 30),
          renderStatus: 'rendered',
          renderedAt: DateTime.utc(2026, 8, 30),
        ),
      ],
    );
  }

  // The `mock://` SCHEME is the downloader's mock sentinel: `downloadSignedPdf`
  // sees it, skips the (impossible) network fetch, and saves a small placeholder
  // PDF instead — so the download flow stays walkable offline. Keep the scheme
  // if these urls ever change.
  @override
  Future<ResumeDownload> downloadResume({
    required String resumeId,
    required String authToken,
  }) async {
    await _delay();
    return const ResumeDownload(
      url: 'mock://downloads/resume/mock-resume-0001.pdf',
      expiresInSeconds: 900,
    );
  }

  @override
  Future<void> shareResume({
    required String resumeId,
    required String channel,
    required String authToken,
  }) async {
    // No-op: canned success so a resume share in mock mode reports `resume.shared`
    // without touching the network. Best-effort telemetry — nothing is stored,
    // no bytes and no PII leave the device (#1317).
    await _delay();
  }

  @override
  Future<InterviewKitDownload> downloadInterviewKit(String tradeKey) async {
    await _delay();
    return const InterviewKitDownload(
      url: 'mock://downloads/interview-kit/mock-kit-0001.pdf',
      expiresInSeconds: 900,
    );
  }

  @override
  Future<List<InterviewKitListItem>> getInterviewKits() async {
    await _delay();
    // A few real trade_keys (a subset of the 15 wired kits), PII-free.
    return const <InterviewKitListItem>[
      InterviewKitListItem(tradeKey: 'cnc_operator', displayName: 'CNC Operator'),
      InterviewKitListItem(tradeKey: 'vmc_operator', displayName: 'VMC Operator'),
      InterviewKitListItem(tradeKey: 'fitter', displayName: 'Fitter'),
    ];
  }

  @override
  Future<InterviewKitContentDto> getInterviewKit(String tradeKey) async {
    await _delay();
    // Canned PREP PACK (mirrors the real content shape: question LISTS, NO
    // answers). Echoes the requested tradeKey. PII-free.
    return InterviewKitContentDto(
      tradeKey: tradeKey,
      displayName: 'CNC Operator',
      overview:
          'Yeh interview aapki machine chalane, drawing padhne aur safety ki '
          'samajh check karta hai. Neeche ke sawaal aur checklist se taiyari karein.',
      commonQuestions: const <String>[
        'Aapne kaun kaun si CNC machine chalayi hai?',
        'Tool offset kaise set karte hain aur first piece kaise check karte hain?',
        'G-code aur M-code mein kya farq hai?',
      ],
      practicalQuestions: const <String>[
        'Saved program se job kaise start karte hain?',
        'Cycle start dabane se pehle kya check karte hain?',
      ],
      safetyQuestions: const <String>[
        'Shop floor par kaun sa PPE pehnte hain?',
        'Machine se ajeeb awaaz aaye to kya karte hain?',
      ],
      drawingMeasurementQuestions: const <String>[
        'Drawing par tolerance kaise padhte hain?',
        'Outer diameter kaise measure karte hain?',
      ],
      skillChecklist: const <String>[
        'Fanuc / Siemens control',
        'GD&T reading',
        'Micrometer aur vernier',
      ],
      reviseBefore: const <String>[
        'Tool offset aur work offset',
        'Basic G/M codes',
      ],
      documentsToCarry: const <String>[
        'Aadhaar card (original + photocopy)',
        'ITI / Diploma certificate',
        'BadaBhai resume printout',
      ],
      commonMistakes: const <String>[
        'Bina drawing padhe job start karna',
        'First piece inspection skip karna',
      ],
      hinglishNote:
          'Aaram se, saaf jawaab dein. Jo aata hai wahi bolein — bluff mat karein.',
    );
  }

  @override
  Future<ProfileSummaryDto> getProfileSummary({required String authToken}) async {
    await _delay();
    // Mirrors the real (NAMELESS) contract: no name field, canonical taxonomy ids
    // + a display name, `strength` as a signal COUNT. Obviously-generic, PII-free.
    return const ProfileSummaryDto(
      profileStatus: 'confirmed',
      confirmedAt: '2026-06-01T00:00:00.000Z',
      tradeDisplayName: 'CNC Operator',
      canonicalTradeId: 'dom_cnc_machining',
      canonicalRoleId: 'role_cnc_turner_operator',
      city: 'Pune',
      strength: 8,
      // PII-free education labels so the Profile/preview education line renders
      // in mock mode (same class as the trade/skill strings).
      educationLevel: '12th',
      educationField: 'Electronics',
    );
  }

  @override
  Future<void> logout({required String authToken}) async {
    // No-op: nothing to revoke in mock mode. The caller still clears the
    // in-memory session locally.
    await _delay();
  }

  @override
  Future<FeedPage> getFeed({
    required String authToken,
    int limit = 50,
    String? tradeKey,
    String? city,
    String? shift,
    int? payMin,
    String? cursor,
  }) async {
    await _delay();
    // Mirrors the real signature (incl. the optional shift/pay_min OUTBOUND
    // filters). The canned feed ignores the server-side narrowing params — like
    // tradeKey/city today — because the deck's client-side match (applyJobFilters)
    // is what visibly narrows the loaded queue in mock mode.
    //
    // ONE PAGE, so `next_cursor` is always null (#2068): the canned deck is
    // shorter than `limit`, which on the real wire is the end of the deck
    // anyway. `cursor` is accepted and IGNORED for the same reason — mock mode
    // never mints one, so nothing can send one back.
    return FeedPage(jobs: _cannedFeed.take(limit).toList(), nextCursor: null);
  }

  @override
  Future<JobSearchPage> searchJobs({
    required String authToken,
    String? q,
    String? city,
    String? state,
    int limit = 20,
    int page = 1,
  }) async {
    await _delay();
    // Real, deterministic in-memory filtering so MOCK mode + any test that runs
    // through it exercises the true behaviour: q is a case-insensitive PARTIAL
    // over title + matched skill, city is a case-insensitive PARTIAL, state is a
    // case-insensitive WHOLE match (mirrors the contract's "city partial / state
    // exact"). An empty dimension does not narrow.
    final String qLower = (q ?? '').trim().toLowerCase();
    final String cityLower = (city ?? '').trim().toLowerCase();
    final String stateLower = (state ?? '').trim().toLowerCase();

    final List<JobSearchItem> matches = _searchCatalog.where((JobSearchItem job) {
      final bool qOk = qLower.isEmpty ||
          job.title.toLowerCase().contains(qLower) ||
          (job.matchedSkillLabel ?? '').toLowerCase().contains(qLower);
      final bool cityOk =
          cityLower.isEmpty || job.city.toLowerCase().contains(cityLower);
      final bool stateOk =
          stateLower.isEmpty || job.state.toLowerCase() == stateLower;
      return qOk && cityOk && stateOk;
    }).toList();

    final int cappedLimit = limit.clamp(1, 50);
    final int safePage = page < 1 ? 1 : page;
    final int start = (safePage - 1) * cappedLimit;
    final int end =
        start + cappedLimit > matches.length ? matches.length : start + cappedLimit;
    final List<JobSearchItem> pageItems =
        start >= matches.length ? <JobSearchItem>[] : matches.sublist(start, end);
    final bool hasMore = start + pageItems.length < matches.length;

    return JobSearchPage(
      items: pageItems,
      page: safePage,
      limit: cappedLimit,
      hasMore: hasMore,
    );
  }

  @override
  Future<JobDetail> jobDetail(String jobId, {required String authToken}) async {
    await _delay();
    final JobDetail? detail = _cannedJobDetails[jobId];
    // Mirror the real contract's neutral 404 for unknown/closed jobs so mock
    // mode exercises the same failure path as the live API.
    if (detail == null) throw ApiException(404, 'Job not found');
    return detail;
  }

  @override
  Future<ApplyResult> applyToJob(
    String jobId, {
    required String authToken,
    int? rank,
    String sourceSurface = 'feed',
  }) async {
    await _delay();
    return ApplyResult(
      ok: true,
      applicationId: 'mock-app-0001',
      action: 'applied',
    );
  }

  @override
  Future<SkipResult> skipJob(
    String jobId, {
    required String authToken,
    String reason = 'other',
  }) async {
    await _delay();
    return SkipResult(
      ok: true,
      applicationId: 'mock-app-0001',
      action: 'skipped',
    );
  }

  @override
  Future<List<AppliedJob>> getMyApplications({required String authToken}) async {
    await _delay();
    // Canned, PII-FREE rows: several action:'applied' (kept) and a couple
    // action:'skipped' (filtered out by the repository) so the applied-only
    // filter is exercised; varied created_at, with some area/reason/rank null to
    // exercise the nullables. Oldest-first, matching the real API ordering.
    // Values MATCH the API's ApplicationAction enum ('applied'|'skipped').
    //
    // Job ids are DISJOINT from [_cannedFeed] on purpose (mock-job-01xx vs
    // mock-job-000x): SwipeRepositoryImpl.getFeed excludes already-APPLIED jobs
    // from the deck (WA-1; skips re-serve — the mind-change path), so applied
    // rows that overlapped the canned feed would honestly (and confusingly)
    // shrink the mock deck. These rows model past decisions on jobs that are
    // no longer open.
    final DateTime now = DateTime.now();
    return <AppliedJob>[
      AppliedJob(
        jobId: 'mock-job-0101',
        tradeKey: 'cnc_operator',
        title: 'CNC Operator',
        city: 'Pune',
        area: 'Chakan',
        action: 'applied',
        reason: null,
        sourceSurface: 'feed',
        rank: 3,
        createdAt: now.subtract(const Duration(days: 4)),
        updatedAt: now.subtract(const Duration(days: 4)),
      ),
      AppliedJob(
        jobId: 'mock-job-0102',
        tradeKey: 'fitter',
        title: 'Fitter',
        city: 'Nashik',
        area: null, // null area -> subtitle falls back to city only
        action: 'skipped', // filtered out
        reason: 'too_far',
        sourceSurface: 'feed',
        rank: 7,
        createdAt: now.subtract(const Duration(days: 2)),
        updatedAt: now.subtract(const Duration(days: 2)),
      ),
      AppliedJob(
        jobId: 'mock-job-0103',
        tradeKey: 'vmc_operator',
        title: 'VMC Operator',
        city: 'Pune',
        area: null, // null area
        action: 'applied',
        reason: null,
        sourceSurface: 'search',
        rank: null, // null rank
        createdAt: now.subtract(const Duration(hours: 6)),
        updatedAt: now.subtract(const Duration(hours: 6)),
      ),
      AppliedJob(
        jobId: 'mock-job-0104',
        tradeKey: 'welder',
        title: 'Welder',
        city: 'Aurangabad',
        area: 'Waluj',
        action: 'skipped', // filtered out
        reason: 'low_pay',
        sourceSurface: 'feed',
        rank: null,
        createdAt: now.subtract(const Duration(hours: 2)),
        updatedAt: now.subtract(const Duration(hours: 2)),
      ),
      AppliedJob(
        jobId: 'mock-job-0105',
        tradeKey: 'cnc_operator',
        title: 'CNC Setter',
        city: 'Pune',
        area: 'Hinjewadi',
        action: 'applied',
        reason: null,
        sourceSurface: 'feed',
        rank: 1,
        createdAt: now.subtract(const Duration(minutes: 25)),
        updatedAt: now.subtract(const Duration(minutes: 25)),
      ),
      // #2753 item 8 — an application BadaBhai Campus created for an RVM
      // student. `source_surface` stays `other` and `rank` is null, exactly as
      // the API's own Campus rows are; the row is information-only when its
      // job read 404s.
      AppliedJob(
        applicationId: 'mock-application-0106',
        jobId: 'mock-job-0106',
        tradeKey: 'vmc_operator',
        title: 'VMC Operator (Campus)',
        city: 'Pune',
        area: null,
        action: 'applied',
        reason: null,
        sourceSurface: 'other',
        rank: null,
        createdAt: now.subtract(const Duration(days: 1)),
        updatedAt: now.subtract(const Duration(days: 1)),
        via: 'campus',
      ),
    ];
  }

  @override
  Future<OnlineInterviewRead> getApplicationOnlineInterview({
    required String authToken,
    required String applicationId,
  }) async {
    await _delay();
    if (applicationId != 'mock-application-0106') {
      return const OnlineInterviewRead.hidden();
    }
    final DateTime now = DateTime.now().toUtc();
    return OnlineInterviewRead.found(
      WorkerOnlineInterview(
        id: 'mock-interview-0106',
        status: 'scheduled',
        interviewAt: now.add(const Duration(days: 2)),
        durationMinutes: 45,
        meetingUrl: 'https://meet.google.com/mock-demo-link',
        recordingStatus: 'available',
        recordingUrl: 'https://drive.google.com/file/d/mock-recording/view',
      ),
    );
  }

  @override
  Future<List<WorkerNotification>> getMyNotifications({
    required String authToken,
  }) async {
    await _delay();
    // Canned, PII-FREE, FACELESS rows mirroring the real allowlist projection —
    // NO employer name, NO pay, NO phone/name. Newest first (API ordering).
    final DateTime now = DateTime.now();
    return <WorkerNotification>[
      WorkerNotification(
        id: 'mock-noti-0001',
        type: 'resume_ready',
        title: 'Resume taiyaar hai',
        body: 'Aapka naya resume ban gaya — dekhein aur download karein.',
        createdAt: now.subtract(const Duration(minutes: 5)),
      ),
      // The worker's OWN apply action. Faceless by design: no employer identity,
      // no job title, no pay — just the server-rendered copy (ADR-0024).
      WorkerNotification(
        id: 'mock-noti-0005',
        type: 'application_sent',
        title: 'Application bhej di',
        body: 'Aapki application aage pahunch gayi.',
        createdAt: now.subtract(const Duration(minutes: 45)),
      ),
      WorkerNotification(
        id: 'mock-noti-0002',
        type: 'profile_ready',
        title: 'Profile taiyaar hai',
        body: 'Aapki profile confirm ho gayi.',
        createdAt: now.subtract(const Duration(hours: 3)),
      ),
      WorkerNotification(
        id: 'mock-noti-0003',
        type: 'voice_processed',
        title: 'Voice note taiyaar',
        body: 'Aapka voice note process ho gaya.',
        createdAt: now.subtract(const Duration(hours: 20)),
      ),
      WorkerNotification(
        id: 'mock-noti-0004',
        type: 'security',
        title: 'Naye device se login',
        body: 'Aapke account mein ek naye device se login hua.',
        createdAt: now.subtract(const Duration(days: 1)),
      ),
    ];
  }

  // --- A2 voice note --------------------------------------------------------

  @override
  Future<VoiceUploadTicket> requestVoiceUploadUrl({
    required String authToken,
  }) async {
    await _delay();
    // Mirrors the real shape (`voice-notes/<workerId>/<uuid>.m4a`) with
    // obviously-fake sentinels. The upload_url is never PUT to in mock mode —
    // the mock-mode pipeline uses MockVoiceStorageUploader, which skips it.
    return const VoiceUploadTicket(
      storagePath: 'voice-notes/mock-worker-0001/mock-clip-0001.m4a',
      uploadUrl: 'https://mock.local/upload/mock-clip-0001',
      expiresInSeconds: 7200,
    );
  }

  @override
  Future<VoiceNoteDetail> fetchVoiceNote({
    required String authToken,
    required String voiceNoteId,
  }) async {
    await _delay();
    // Canned, PII-FREE transcript — KEEP IN SYNC with the string returned by
    // MockVoiceTranscriptResolver (features/voice/data/voice_pipeline_impl.dart);
    // a parity test asserts they match.
    return const VoiceNoteDetail(
      voiceNoteId: 'mock-voice-0001',
      durationSeconds: 12,
      transcriptText:
          'Main CNC machine par 4 saal se kaam kar raha hoon, Fanuc control aata hai.',
      transcriptEnglish:
          'I have worked on CNC machines for 4 years and know Fanuc controls.',
      transcriptConfidence: 0.92,
    );
  }

  @override
  Future<VoiceUploadResult> uploadVoiceNote({
    required String authToken,
    required String sessionId,
    required String storagePath,
    required int durationSeconds,
  }) async {
    await _delay();
    return VoiceUploadResult(
      voiceNoteId: 'mock-voice-0001',
      durationSeconds: durationSeconds,
    );
  }

  @override
  Future<TranscribeResult> transcribeVoiceNote({
    required String authToken,
    required String voiceNoteId,
  }) async {
    await _delay();
    return const TranscribeResult(aiJobId: 'mock-voice-job-0001', status: 'queued');
  }

  @override
  Future<AiJob> awaitAiJob(
    String aiJobId, {
    required String authToken,
    int maxAttempts = 40,
    Duration pollInterval = const Duration(milliseconds: 350),
  }) async {
    await _delay();
    // Canned COMPLETED transcription job — terminal on the first poll, no network.
    return const AiJob(
      status: 'completed',
      profileId: null,
      voiceNoteId: 'mock-voice-0001',
    );
  }

  // --- A3 referral invite ---------------------------------------------------

  @override
  Future<InviteResult> createInvite({
    required String authToken,
    String? campaign,
  }) async {
    await _delay();
    // 12-hex code, obviously-fake sentinel. Link mirrors the real `/i/<code>`.
    return const InviteResult(
      inviteId: 'mock-invite-0001',
      code: 'abcdef012345',
      link: '/i/abcdef012345',
    );
  }

  @override
  Future<void> attributeReferral({
    required String authToken,
    required String code,
    String? source,
  }) async {
    // No-op: the real route returns a NEUTRAL {ok:true} regardless of outcome
    // (no-oracle) and its body is ignored, so mock mode simply absorbs the
    // best-effort side-signal — no network, nothing stored, PII-free.
    await _delay();
  }

  // --- A4 DPDP account delete ----------------------------------------------

  /// Pending mock deletion due time (ADR-0031 grace) — set by
  /// [confirmAccountDelete], cleared by [cancelAccountDelete], so the
  /// scheduled-banner → cancel round trip is walkable in mock mode.
  DateTime? _deletionScheduledFor;

  @override
  Future<AccountDeleteRequestResult> requestAccountDelete({
    required String authToken,
  }) async {
    await _delay();
    return const AccountDeleteRequestResult(success: true, resendInSeconds: 30);
  }

  @override
  Future<AccountDeleteConfirmResult> confirmAccountDelete({
    required String authToken,
    required String otp,
  }) async {
    await _delay();
    // Mirrors the real 200 {success, scheduled_for}: the delete is SCHEDULED
    // for now + 7 days — nothing is wiped, the mock session stays usable.
    _deletionScheduledFor = DateTime.now().add(const Duration(days: 7));
    return AccountDeleteConfirmResult(
      success: true,
      scheduledFor: _deletionScheduledFor,
    );
  }

  @override
  Future<void> cancelAccountDelete({required String authToken}) async {
    await _delay();
    // Idempotent, like the real route: cancelling with nothing pending is a
    // no-op success.
    _deletionScheduledFor = null;
  }

  @override
  Future<void> deleteAccountImmediatelyForTest({
    required String authToken,
  }) async {
    await _delay();
    // Mirrors the real 2xx = SUCCESS contract: the mock account is "gone". No
    // request leaves the device (this override keeps mock mode off the network),
    // and the caller performs the local session wipe just as the real path does.
    _deletionScheduledFor = null;
  }

  // ── Network methods that were missing an override (#719 + gap scan). ──
  // Without these, mock mode falls through to the real ApiClient and fires a
  // request at mock://local (e.g. VoiceFormActionLog.flush → recordWorkerActions
  // on every flush). Each is a no-op / canned value; no request leaves the
  // device, honoring the class contract above.

  @override
  Future<void> recordWorkerActions({
    required String authToken,
    required List<Map<String, dynamic>> actions,
  }) async {
    await _delay();
  }

  @override
  Future<String?> latestChatSessionId({required String authToken}) async {
    await _delay();
    return null;
  }

  /// ADR-0044/0046 — DEMO MODE *IS* A COMPANION WORKER, and serves the whole v2
  /// surface offline.
  ///
  /// WHY THIS CHANGED. The companion only appears for a worker the SERVER calls
  /// a companion worker — a confirmed profile, no live session after it, no
  /// pending form handover — and only when two Firebase levers are on. That is
  /// correct in production and impossible to arrange on a demo phone: a fresh
  /// account lands on `/name`, and the Remote Config console is another team's.
  /// So the feature could be finished, merged and green, and still be
  /// unviewable by the person who asked for it. Demo mode exists precisely so
  /// "the whole UI is walkable with no backend running" (see this file's own
  /// header); the companion was left out of that promise, and this puts it back.
  ///
  /// EVERYTHING HERE IS CANNED AND PII-FREE. No network, no account, no flags.
  /// `USE_MOCKS=true` is compile-time and defaults to false, so none of this can
  /// reach a real build.
  @override
  Future<CompanionOpen> getChatCompanion({required String authToken}) async {
    await _delay();
    return CompanionOpen(
      companion: true,
      digestKey: 'demo-digest-1',
      turn: ChatReply.fromJson(_companionRecapJson()),
    );
  }

  /// The recap the demo companion opens on, with the three task chips.
  Map<String, dynamic> _companionRecapJson() => <String, dynamic>{
        'mode': 'companion',
        'digest_key': 'demo-digest-1',
        'reply': 'Namaste. Aapki profile taiyaar hai.\n'
            'Ab tak 2 jobs par apply kiya hai, aur 1 employer ne aapka resume dekha.',
        'tts_text': 'नमस्ते। आपकी प्रोफ़ाइल तैयार है।',
        'blocked': false,
        'is_mock': true,
        'session_ended': false,
        'extraction_ready': false,
        'unanswered_essentials': <String>[],
        'input_mode': 'text',
        'question_kind': 'disambiguate',
        'suggested_followups': <String>[],
        'suggested_options': <Map<String, dynamic>>[
          <String, dynamic>{
            'option_key': 'companion_task:edit_resume',
            'label_text': 'Resume badlo',
            'is_none_of_above': false,
          },
          <String, dynamic>{
            'option_key': 'companion_task:new_resume',
            'label_text': 'Naya resume',
            'is_none_of_above': false,
          },
          <String, dynamic>{
            'option_key': 'companion_task:career_talk',
            'label_text': 'Career ki baat',
            'is_none_of_above': false,
          },
          <String, dynamic>{
            'option_key': 'companion_jobs_tab',
            'label_text': 'Sabhi jobs dekhein',
            'is_none_of_above': false,
          },
        ],
      };

  /// The demo companion's ONE answer, chosen by what the worker said.
  ///
  /// It routes on the chip LABELS the recap offers, which is exactly how the
  /// real thing works — a task chip is posted as ordinary text and the server's
  /// classifier reads it. Anything else gets a plain reply, so typing never
  /// dead-ends.
  @override
  Future<ChatReply> sendCompanionMessage({
    required String authToken,
    required String text,
    String? submissionId,
  }) async {
    await _delay();
    final String said = text.trim().toLowerCase();

    // "Resume badlo" → the EDIT CARD (ADR-0046 P1). Three rows, one of each
    // operation, so the card shows every shape it can take: an add, an edit
    // and a delete. The values are deliberately the raw closed-set tokens the
    // real server sends (`night`, `true`), so the demo also proves the app
    // humanises them instead of printing ids at the worker.
    if (said.contains('resume badlo') || said.contains('badal')) {
      return ChatReply.fromJson(<String, dynamic>{
        ..._companionTurnBase(
          'Ye badlav karne hain? Tick hata kar chun sakte hain.',
        ),
        'edit_proposal': <String, dynamic>{
          'proposal_id': 'demo-proposal-1',
          'expires_at': DateTime.now()
              .add(const Duration(minutes: 3))
              .toUtc()
              .toIso8601String(),
          'rows': <Map<String, dynamic>>[
            <String, dynamic>{
              'row_id': '11111111-1111-4111-8111-111111111111',
              'section_label': 'Skills',
              'op': 'add',
              'before': null,
              'after': 'Welding',
              // The three ADDITIVE row labels the real server always sends
              // (contracts §5.1). Free text keeps a null display, a closed-set
              // token carries its dictionary label.
              'field_label': 'Skill',
              'before_display': null,
              'after_display': null,
            },
            <String, dynamic>{
              'row_id': '22222222-2222-4222-8222-222222222222',
              'section_label': 'Shift',
              'op': 'edit',
              'before': 'day',
              'after': 'night',
              'field_label': 'Shift',
              'before_display': 'Day shift',
              'after_display': 'Night shift',
            },
            <String, dynamic>{
              'row_id': '33333333-3333-4333-8333-333333333333',
              'section_label': 'Languages',
              'op': 'delete',
              'before': 'Hindi',
              'after': null,
              'field_label': 'Bhasha',
              'before_display': 'Hindi',
              'after_display': null,
            },
          ],
        },
      });
    }

    // "Career ki baat" → a MODEL-WRITTEN answer (P3): several lines, its own
    // follow-up chips, and `read_aloud: false` — which is what makes the app
    // withhold the speaker button, since a machine-written line has no reviewed
    // Devanagari twin.
    if (said.contains('career')) {
      return ChatReply.fromJson(<String, dynamic>{
        ..._companionTurnBase(
          'Welding mein aage badhne ke teen raaste hain.\n'
          'NDT certificate sabse tez hai — 2-3 mahine.\n'
          'Uske baad supervisor ya QC inspector ban sakte hain.',
        ),
        'read_aloud': false,
        'suggested_followups': <String>[
          'NDT kya hai',
          'Kitna kharcha',
          'Kahan seekhein',
        ],
      });
    }

    // "Naya resume" → the P2 cool-down, so the composer lock and its live
    // countdown can be seen without waiting for a real faltu strike.
    if (said.contains('naya resume')) {
      return ChatReply.fromJson(<String, dynamic>{
        ..._companionTurnBase('Abhi thodi der ruk jaayein.'),
        'cooldown_until': DateTime.now()
            .add(const Duration(minutes: 2))
            .toUtc()
            .toIso8601String(),
      });
    }

    return ChatReply.fromJson(
      _companionTurnBase('Samajh gaya. Aur kuch poochna hai?'),
    );
  }

  /// The fields every demo companion turn carries. Chips are repeated on each
  /// turn so the worker always has a next step, exactly as the recap does.
  Map<String, dynamic> _companionTurnBase(String reply) => <String, dynamic>{
        ..._companionRecapJson(),
        'reply': reply,
        'tts_text': null,
      };

  /// Haan — the demo applies the ticked rows and answers a normal turn, which is
  /// what the real route does. The count comes back in the reply so the worker
  /// can see their own choice was heard.
  @override
  Future<ChatReply> confirmCompanionEdit({
    required String authToken,
    required String proposalId,
    required List<String> rowIds,
    String? submissionId,
  }) async {
    await _delay();
    final String n = rowIds.length == 1 ? '1 badlav' : '${rowIds.length} badlav';
    return ChatReply.fromJson(
      _companionTurnBase('Ho gaya — $n aapke resume mein laga diye.'),
    );
  }

  /// Nahi — nothing is applied, and the card goes away.
  @override
  Future<ChatReply> cancelCompanionEdit({
    required String authToken,
    required String proposalId,
    String? submissionId,
  }) async {
    await _delay();
    return ChatReply.fromJson(
      _companionTurnBase('Theek hai, kuch nahi badla.'),
    );
  }

  /// Mock display preference. The switch stays CLOSED (theme_open: false), the
  /// production default, so mock mode shows no Appearance row; the debug ink
  /// toggle in Settings is the way to preview dark.
  String _mockDisplayTheme = 'light';

  @override
  Future<Map<String, dynamic>> getDisplayPrefs({
    required String authToken,
  }) async {
    await _delay();
    return <String, dynamic>{
      'theme': _mockDisplayTheme,
      'theme_open': false,
    };
  }

  @override
  Future<Map<String, dynamic>> updateDisplayPrefs({
    required String theme,
    required String authToken,
  }) async {
    await _delay();
    _mockDisplayTheme = theme;
    return <String, dynamic>{'theme': theme, 'theme_open': false};
  }

  @override
  Future<bool> getNotificationPrefs({required String authToken}) async {
    await _delay();
    return true;
  }

  @override
  Future<void> updateNotificationPrefs({
    required bool enabled,
    required String authToken,
  }) async {
    await _delay();
  }

  @override
  Future<void> markNotificationsRead({required String authToken}) async {
    await _delay();
  }

  // ── E0 in-app relay (FE #1628). Canned, FACELESS: no payer identity exists
  // on the wire, so none can appear here. One thread with one inbound message
  // so the list + thread + reply + read flows are all exercisable in mock mode.

  static final DateTime _mockRelayAt =
      DateTime.fromMillisecondsSinceEpoch(0).add(const Duration(days: 20000));

  @override
  Future<List<RelayThreadDto>> getRelayThreads({
    required String authToken,
  }) async {
    await _delay();
    return <RelayThreadDto>[
      RelayThreadDto(
        unlockId: 'mock-unlock-0001',
        lastMessageAt: _mockRelayAt,
        unreadCount: 1,
      ),
    ];
  }

  @override
  Future<List<RelayMessageDto>?> getRelayThread({
    required String authToken,
    required String unlockId,
  }) async {
    await _delay();
    if (unlockId != 'mock-unlock-0001') return null;
    return <RelayMessageDto>[
      RelayMessageDto(
        messageId: 'mock-message-0001',
        direction: 'payer_to_worker',
        text: 'Aap kaam ke liye available hain?',
        createdAt: _mockRelayAt,
      ),
    ];
  }

  @override
  Future<bool> sendRelayReply({
    required String authToken,
    required String unlockId,
    required String text,
  }) async {
    await _delay();
    return unlockId == 'mock-unlock-0001' && text.trim().isNotEmpty;
  }

  @override
  Future<void> markRelayThreadRead({
    required String authToken,
    required String unlockId,
  }) async {
    await _delay();
  }

  // ── #1341 — the trade form. Session-local, no network: a fixed CNC-turner
  // shape carrying one of every `answer_type` (multi_select, a searchable
  // multi_select past the 12-option threshold, boolean, text) so every screen
  // renders in mock mode, plus both marker screens. Answers submitted in this
  // session are held in [_mockTradeFormAnswers] and replayed back on the next
  // `getTradeForm`, so mock mode exercises the resumable-fill-in behaviour too
  // (though, being in-memory only, NOT across an app restart — that guarantee
  // is the real backend's).

  final Map<String, Map<String, dynamic>> _mockTradeFormAnswers =
      <String, Map<String, dynamic>>{};

  /// #1519 — `answer_type` per served question key, so a typed answer on a
  /// chip question is stored the server's way (`other_text`, not `text`).
  final Map<String, String> _mockTradeFormAnswerTypes = <String, String>{};

  static const int _kMockTradeFormTotalQuestions = 4;

  /// #1356 — DEFAULT FALSE, matching production reality: `TRADE_FORM_KINDS` covers
  /// exactly one trade (cnc_turner) today, so the overwhelming majority of mock
  /// journeys must see the SAME "no form" 404 a real non-turner worker gets — the
  /// #1344 pre-check in `ProfileCubit` calls this on every confirmed profile, and
  /// an always-present canned form silently routed EVERY mock journey to the trade
  /// form instead of the common `/finishing` path. Flip to true in a test that
  /// specifically wants to exercise the trade-form screen through the full app
  /// (e.g. a future chat-handover mock scenario) — `TradeFormScreen`'s own widget
  /// tests already use a dedicated fake repository and never touch this flag.
  bool mockHasTradeForm = false;

  Map<String, dynamic> _mockTradeFormQuestion({
    required String key,
    required String prompt,
    required String why,
    required String answerType,
    List<List<String>> options = const <List<String>>[],
    bool searchable = false,
  }) {
    _mockTradeFormAnswerTypes[key] = answerType;
    return <String, dynamic>{
      'type': 'question',
      'question': <String, dynamic>{
        'question_key': key,
        'prompt_text': prompt,
        'why_text': why,
        'answer_type': answerType,
        'options': <Map<String, dynamic>>[
          for (final List<String> o in options)
            <String, dynamic>{
              'option_key': o[0],
              'label_text': o[1],
              'is_none_of_above': false,
            },
        ],
      },
      'ui': <String, dynamic>{'searchable': searchable},
      'answer': _mockTradeFormAnswers[key],
    };
  }

  /// #1698 — whether mock mode offers the TIER SCREEN.
  ///
  /// Defaults to FALSE for the same reason `PROFILING_TIERS_ENABLED` does on a
  /// real box: tiers are dark until the packs are re-seeded, and mock mode's
  /// job is to mirror the server a worker would actually meet, not the one we
  /// hope to ship. A demo or a test flips it.
  bool mockProfilingTiersEnabled = false;

  /// #1698 — GET /profiling/form/tiers.
  ///
  /// With tiers off this answers `enabled: false`, which is the ordinary
  /// answer on every box today and keeps mock mode opening the full form
  /// exactly as it always has. With them on it serves three priced tiers so
  /// the screen can be walked offline; the minutes are FIXED literals, because
  /// the real ones are computed per role and mock mode has no role engine to
  /// compute them from.
  @override
  Future<Map<String, dynamic>> getProfilingTiers({
    required String authToken,
  }) async {
    await _delay();
    if (!mockProfilingTiersEnabled) {
      return <String, dynamic>{
        'enabled': false,
        'kind': 'cnc_turner',
        'needs_choice': false,
        'current_tier': null,
        'upgradable_to': <String>[],
        'tiers': <Map<String, dynamic>>[],
      };
    }
    return <String, dynamic>{
      'enabled': true,
      'kind': 'cnc_turner',
      'needs_choice': _mockChosenTier == null,
      'current_tier': _mockChosenTier,
      'upgradable_to': switch (_mockChosenTier) {
        'easy' => <String>['medium', 'hard'],
        'medium' => <String>['hard'],
        _ => <String>[],
      },
      'tiers': <Map<String, dynamic>>[
        <String, dynamic>{
          'tier': 'easy',
          'min_minutes': 2,
          'max_minutes': 3,
          'question_count': 6,
        },
        <String, dynamic>{
          'tier': 'medium',
          'min_minutes': 5,
          'max_minutes': 7,
          'question_count': 14,
        },
        <String, dynamic>{
          'tier': 'hard',
          'min_minutes': 10,
          'max_minutes': 12,
          'question_count': 23,
        },
      ],
    };
  }

  /// The tier this mock worker has chosen, if any. Held in memory only, like
  /// every other mock write.
  String? _mockChosenTier;

  /// #1698 — POST /profiling/form/tier. Honours the real rule that matters
  /// most: tiers only ever go UP, and the same tier twice is `unchanged`.
  @override
  Future<Map<String, dynamic>> chooseProfilingTier({
    required String authToken,
    required String tier,
  }) async {
    await _delay();
    const List<String> order = <String>['easy', 'medium', 'hard'];
    final String? previous = _mockChosenTier;
    final String change;
    if (previous == null) {
      change = 'selected';
    } else if (previous == tier) {
      change = 'unchanged';
    } else if (order.indexOf(tier) > order.indexOf(previous)) {
      change = 'upgraded';
    } else {
      // The app never offers a downgrade; mirror the server's refusal rather
      // than quietly accepting one here and hiding a client bug.
      throw ApiException(409, 'Tier cannot be lowered');
    }
    _mockChosenTier = tier;
    return <String, dynamic>{
      'tier': tier,
      'previous_tier': previous,
      'change': change,
    };
  }

  @override
  Future<Map<String, dynamic>> getTradeForm({
    required String authToken,
    String? view,
  }) async {
    await _delay();
    // Mirror the real contract's neutral 404 for a worker with no form (#1356) —
    // see `mockHasTradeForm`'s doc comment for why this is the correct default.
    if (!mockHasTradeForm) throw ApiException(404, 'Not found');
    return <String, dynamic>{
      'kind': 'cnc_turner',
      'pack_id': 'qp_cnc_turning',
      'pack_version': 1,
      'sections': <Map<String, dynamic>>[
        <String, dynamic>{
          'id': 'capability',
          'title': 'Machines, controllers & capability',
          'screens': <Map<String, dynamic>>[
            _mockTradeFormQuestion(
              key: 'turning_machine',
              prompt: 'Aap kaunsi turning machine chalate hain?',
              why: 'Machine ke hisaab se sahi kaam dikhaya jaata hai.',
              answerType: 'multi_select',
              options: const <List<String>>[
                <String>['cnc_lathe', 'CNC lathe ya turning centre'],
                <String>['conventional_lathe', 'Khraad ya conventional lathe'],
                <String>['capstan_lathe', 'Capstan lathe'],
                <String>['turret_lathe', 'Turret lathe'],
                <String>['vtl', 'VTL'],
                <String>['none_of_these', 'In me se koi nahi'],
              ],
            ),
            _mockTradeFormQuestion(
              key: 'material_worked',
              prompt: 'Aap kaunsi dhaatu par kaam karte hain?',
              why: 'Material ke hisaab se sahi factory dikhayi jaati hai.',
              answerType: 'multi_select',
              searchable: true,
              options: const <List<String>>[
                <String>['mild_steel', 'Mild steel'],
                <String>['stainless_steel', 'Stainless steel'],
                <String>['brass', 'Peetal / Brass'],
                <String>['aluminium', 'Aluminium'],
                <String>['cast_iron', 'Cast iron'],
                <String>['copper', 'Taamba / Copper'],
                <String>['bronze', 'Bronze'],
                <String>['alloy_steel', 'Alloy steel'],
                <String>['tool_steel', 'Tool steel'],
                <String>['titanium', 'Titanium'],
                <String>['nickel_alloy', 'Nickel alloy'],
                <String>['plastic', 'Plastic'],
                <String>['die_steel', 'Die steel'],
                <String>['none_of_these', 'In me se koi nahi'],
              ],
            ),
            _mockTradeFormQuestion(
              key: 'drawing_reading',
              prompt: 'Kya aap engineering drawing padh sakte hain?',
              why: 'Drawing padhne wale operator ko zyada zimmedari milti hai.',
              answerType: 'boolean',
            ),
          ],
        },
        const <String, dynamic>{
          'id': 'terms',
          'title': 'Availability & terms',
          'screens': <Map<String, dynamic>>[
            <String, dynamic>{
              'type': 'preferences',
              'endpoint': 'PUT /workers/me/work-preferences',
            },
          ],
        },
        const <String, dynamic>{
          'id': 'work_history',
          'title': 'Work history',
          'screens': <Map<String, dynamic>>[
            <String, dynamic>{
              'type': 'employment',
              'endpoint': 'PUT /workers/me/employment',
            },
          ],
        },
        <String, dynamic>{
          'id': 'qualifications',
          'title': 'Qualification, documents & languages',
          'screens': <Map<String, dynamic>>[
            _mockTradeFormQuestion(
              key: 'iti_project_work',
              prompt: 'ITI me kya banaya tha? Apne shabdon me bataiye.',
              why: 'Banaya hua job dikhata hai ki aap kya kar sakte hain.',
              answerType: 'text',
            ),
          ],
        },
      ],
    };
  }

  @override
  Future<Map<String, dynamic>> submitTradeFormAnswer({
    required String authToken,
    required Map<String, dynamic> body,
  }) async {
    await _delay();
    final String key = body['question_key'] as String? ?? '';
    final Map<String, dynamic> answer =
        (body['answer'] as Map).cast<String, dynamic>();
    final List<dynamic> keys =
        (answer['option_keys'] as List<dynamic>?) ?? const <dynamic>[];
    final bool declined =
        answer['kind'] == 'declined' || (answer['kind'] == 'chips' && keys.isEmpty);
    final String status = declined ? 'declined' : 'answered';
    // #1519 — the server trims a typed answer and, on a single/multi-select
    // question, keeps it ONLY in `other_text` (never `text`, no chips).
    final String? typed = answer['kind'] == 'text'
        ? (answer['text'] as String? ?? '').trim()
        : null;
    final String? type = _mockTradeFormAnswerTypes[key];
    final bool typedOnChips =
        typed != null && (type == 'single_select' || type == 'multi_select');
    _mockTradeFormAnswers[key] = <String, dynamic>{
      'status': status,
      'option_keys': answer['kind'] == 'chips' ? keys : const <dynamic>[],
      'text': typedOnChips ? null : typed,
      'number': null,
      'bool': answer['kind'] == 'boolean' ? answer['value'] : null,
      'other_text': typedOnChips ? typed : null,
    };
    return <String, dynamic>{
      'question_key': key,
      'status': status,
      'answered': _mockTradeFormAnswers.length,
      'total': _kMockTradeFormTotalQuestions,
    };
  }

  // --- Résumé import (#1499) ------------------------------------------------

  /// #1499 — DEFAULT FALSE, matching production reality exactly as
  /// [mockHasTradeForm] does: `RESUME_UPLOADS_BUCKET` is unset on every box
  /// today, so every processing route answers 503 and the résumé screen's
  /// REAL behaviour is the dormant one. Mock mode must show that by default,
  /// or the door nobody can open looks open in every dev build.
  ///
  /// Flip to true to exercise the upload path end-to-end.
  bool mockResumeUploadsEnabled = false;

  /// What a mock import resolves to once "parsing" finishes. Only meaningful
  /// while [mockResumeUploadsEnabled]. `chat` is the DEFAULT because it is the
  /// common outcome in production too — only 9 of 21 trades have a form at all.
  ResumeImportRoute? mockResumeImportRoute = ResumeImportRoute.chat;

  /// Set to a closed-set reason to make a mock import FAIL instead of parsing.
  /// The value is never rendered (ruling D9 maps every reason to one line); it
  /// exists so the failure branch is reachable in mock mode.
  String? mockResumeImportFailure;

  /// How many polls a mock import spends in `parsing` before it settles, so the
  /// polling state actually renders instead of being skipped.
  int mockResumeImportPollsBeforeDone = 2;

  int _mockResumeImportPolls = 0;

  ResumeImportDto _mockImport(ResumeImportStatus status) => ResumeImportDto(
        importId: 'mock-import-0001',
        status: status,
        // NULL until parsing finishes — the real contract, and the one thing a
        // client must not shortcut.
        route: status == ResumeImportStatus.parsed ? mockResumeImportRoute : null,
        formKind: status == ResumeImportStatus.parsed &&
                mockResumeImportRoute == ResumeImportRoute.form
            ? 'cnc_turner'
            : null,
        failureReason:
            status == ResumeImportStatus.failed ? mockResumeImportFailure : null,
      );

  @override
  Future<SignedUploadTicket> createResumeUploadUrl({
    required String mime,
    required String authToken,
  }) async {
    await _delay();
    if (!mockResumeUploadsEnabled) {
      throw ApiException(503, 'résumé uploads not enabled');
    }
    // Mirrors the real key shape (`resume-uploads/<workerId>/<uuid>.<ext>`)
    // with obviously-fake sentinels. Never PUT to in mock mode — the mock
    // uploader skips the network leg entirely.
    return const SignedUploadTicket(
      storagePath: 'resume-uploads/mock-worker-0001/mock-resume-0001.pdf',
      uploadUrl: 'https://mock.local/upload/mock-resume-0001',
      expiresInSeconds: 600,
    );
  }

  @override
  Future<ResumeImportDto> confirmResumeImport({
    required String storagePath,
    required String authToken,
  }) async {
    await _delay();
    if (!mockResumeUploadsEnabled) {
      throw ApiException(503, 'résumé uploads not enabled');
    }
    _mockResumeImportPolls = 0;
    return _mockImport(ResumeImportStatus.uploaded);
  }

  @override
  Future<ResumeImportDto> getResumeImport({
    required String importId,
    required String authToken,
  }) async {
    await _delay();
    // NOT dormancy-gated, mirroring the real controller: the read-back route
    // processes nothing, so it is neither purpose-gated nor bucket-gated there.
    _mockResumeImportPolls++;
    if (_mockResumeImportPolls <= mockResumeImportPollsBeforeDone) {
      return _mockImport(ResumeImportStatus.parsing);
    }
    return _mockImport(mockResumeImportFailure != null
        ? ResumeImportStatus.failed
        : ResumeImportStatus.parsed);
  }
}

/// One canned assistant turn (reply + suggested follow-up chips + the engine's
/// `extraction_ready` for that turn).
class _CannedTurn {
  const _CannedTurn(
    this.reply,
    this.followups, {
    this.extractionReady = false,
    this.answerType,
  });
  final String reply;
  final List<String> followups;

  /// `answer_type` (#1559 / #1583), so mock mode draws the multi-select tick
  /// row, the boolean Haan / Nahi and the number keypad the real engine asks
  /// for. Null = no pack item on screen, today's chips.
  final ChatAnswerType? answerType;

  /// Mirrors the real engine (#421): readiness only arrives once enough topics
  /// have been covered, so mock mode exercises the SAME gate as production
  /// instead of silently unlocking the CTA on turn one.
  final bool extractionReady;
}

/// A few PII-free assistant turns cycled by [MockApiClient.sendMessage].
const List<_CannedTurn> _cannedTurns = <_CannedTurn>[
  _CannedTurn(
    'Got it. Which machines have you operated — CNC, VMC, or both?',
    <String>['CNC', 'VMC', 'Both'],
  ),
  _CannedTurn(
    'Nice. How many years of experience do you have on those machines?',
    <String>['1–2 years', '3–5 years', '5+ years'],
  ),
  _CannedTurn(
    'Which controls are you comfortable with?',
    <String>['Fanuc', 'Siemens', 'Both'],
  ),
  _CannedTurn(
    'Thanks — that is enough to build your profile. Tap continue when ready.',
    <String>['Continue'],
    extractionReady: true,
  ),
  // #1559 / #1583 — qp_universal@4's tail asks, verbatim, one per answer
  // type. AFTER the ready turn, so readiness still lands on the fourth send.
  _CannedTurn(
    'Aap kaun kaun si bhasha bolte hain?',
    <String>['Hindi', 'English', 'Marathi', 'Bhojpuri'],
    extractionReady: true,
    answerType: ChatAnswerType.multiSelect,
  ),
  _CannedTurn(
    'Kya aap ghar se door kaam ke liye ja sakte hain?',
    <String>[],
    extractionReady: true,
    answerType: ChatAnswerType.boolean,
  ),
  _CannedTurn(
    'Kaam ke liye aap kitne km tak ja sakte hain?',
    <String>[],
    extractionReady: true,
    answerType: ChatAnswerType.number,
  ),
];

/// A generic, PII-free resume body for mock mode — no real worker information.
const String _cannedResume = '''CNC / VMC OPERATOR — CANDIDATE PROFILE (MOCK)

Trade: CNC / VMC Operator
Experience: 4 years on 3-axis and 4-axis machining centres
Skills: Fanuc & Siemens controls, GD&T, micrometer & vernier gauges,
        tool offsets, first-article inspection
Availability: Immediate
Location: Pune (open to relocate)

This is mock data for UI development — it contains no real worker information.''';

/// PII-free seed feed for mock mode: coarse trade / title / city / area, the
/// job's experience window, and (ADR-0024 addendum, 2026-07-16) the additive
/// pay band + shift — still no employer of any shape (mirrors the real `/feed`
/// contract). Item 3 leaves [FeedItem.area] null to exercise the nullable path.
///
/// The experience windows are DELIBERATELY varied, and item 4 leaves them null:
/// the Jobs-tab filters match on trade/city/experience, so a canned feed with a
/// uniform (or absent) window would make the Experience filter look broken in
/// mock mode — every band would match everything. Mock data has to mirror the
/// contract closely enough that the controls behave the same as against the real
/// feed. The null window is the honest "no bound stated" case, which by contract
/// matches EVERY band (see `jobMatchesExperience`).
///
/// Pay/shift are likewise varied: item 3 carries a one-sided band (min only)
/// and item 4 states neither — the honest nulls whose card rows must HIDE.
/// KEEP IN PARITY with [_cannedJobDetails] (a test asserts the shared fields
/// match, like the real feed and detail routes reading the same jobs row).
/// A mock posting date [daysAgo] days before the run date, so the feed's
/// recency line is exercised in mock mode without pinning a calendar date that
/// would age into "10 months old" the week after it was written.
DateTime _mockPostedAt(int daysAgo) =>
    DateTime.now().subtract(Duration(days: daysAgo));

final List<FeedItem> _cannedFeed = <FeedItem>[
  FeedItem(
    jobId: 'mock-job-0001',
    tradeKey: 'cnc_operator',
    title: 'CNC Operator',
    city: 'Pune',
    area: 'Chakan',
    minExperienceYears: 0,
    maxExperienceYears: 2,
    payMin: 16000,
    payMax: 26000,
    shift: 'day',
    rank: 1,
    // #1648 — the poster stated what the band means. The other rows leave it
    // NULL on purpose: that is the common case, and their cards must show the
    // band with no pay-type pill.
    payType: 'in_hand',
    // #1649 — a REAL posting date, so the header's "aaj N naye jobs" line has
    // something true to count in mock mode. Relative to the run date: this row
    // is today's, 0002 is two days old, 0003 is ten, and 0004 states none.
    postedAt: _mockPostedAt(0),
    // Card content the REAL feed sends (#1561) — kept identical to
    // [_cannedJobDetails] for this id, exactly as the two real routes read the
    // same row.
    neededBy: 'immediate',
    description:
        'CNC lathe par production ka kaam. Drawing padh kar job set karna, '
        'tool offset lagana aur first piece check karna hoga. Naye log bhi '
        'apply kar sakte hain — training milegi.',
    requirements: <String>['Fanuc control', 'ITI / Diploma', 'Drawing reading'],
    benefits: <String>['PF + ESI', 'Overtime pay', 'Canteen'],
  ),
  FeedItem(
    jobId: 'mock-job-0002',
    tradeKey: 'vmc_setter',
    title: 'VMC Setter',
    city: 'Pune',
    area: 'Hinjewadi',
    minExperienceYears: 2,
    maxExperienceYears: 5,
    payMin: 22000,
    payMax: 32000,
    shift: 'rotational',
    rank: 2,
    payType: 'gross',
    postedAt: _mockPostedAt(2),
    neededBy: 'soon',
    description:
        'VMC machine par setting aur programming ka kaam. Fixture lagana, '
        'program prove-out karna aur quality maintain karna hoga.',
    requirements: <String>['VMC setting', 'Siemens control', 'GD&T basics'],
    benefits: <String>['PF + ESI', 'Bus facility'],
  ),
  FeedItem(
    jobId: 'mock-job-0003',
    tradeKey: 'welder',
    title: 'Welder',
    city: 'Nashik',
    area: null,
    minExperienceYears: 5,
    maxExperienceYears: null,
    payMin: 18000,
    payMax: null,
    shift: 'night',
    rank: 3,
    postedAt: _mockPostedAt(10),
    neededBy: 'flexible',
    description:
        'MIG welding ka experience chahiye. Structure fabrication ka kaam '
        'hai — safety gear diya jayega.',
    requirements: <String>['MIG welding'],
    // benefits deliberately absent — the chip group must HIDE, not render empty.
  ),
  FeedItem(
    jobId: 'mock-job-0004',
    tradeKey: 'fitter',
    title: 'Fitter',
    city: 'Aurangabad',
    area: 'Waluj',
    rank: 4,
  ),
];

/// Canned OPEN jobs for the mock `GET /jobs/search`. Spans a few titles across
/// Rajasthan (Kota / Jaipur) and Maharashtra (Pune / Nashik) so the product
/// examples ("CNC operator" in "Kota, Rajasthan") return real, deterministic
/// hits and the title/city/state filters are all visibly exercised in MOCK mode.
///
/// PII-FREE BY CONTRACT: obviously-fake `mock-search-*` ids, generic titles, and
/// NOTHING employer-shaped — coarse place, pay band, year-count window and the
/// coarse shift enum only, exactly like the real search response.
final List<JobSearchItem> _searchCatalog = <JobSearchItem>[
  JobSearchItem(
    jobId: 'mock-search-0001',
    title: 'CNC Operator',
    city: 'Kota',
    state: 'Rajasthan',
    area: 'Industrial Area',
    payMin: 18000,
    payMax: 28000,
    shift: 'day',
    minExperienceYears: 1,
    maxExperienceYears: 4,
    matchedSkillLabel: 'CNC Operator',
    publishedAt: DateTime.utc(2026, 8, 10),
  ),
  JobSearchItem(
    jobId: 'mock-search-0002',
    title: 'CNC Machinist',
    city: 'Jaipur',
    state: 'Rajasthan',
    area: 'Sitapura',
    payMin: 20000,
    payMax: 32000,
    shift: 'rotational',
    minExperienceYears: 2,
    maxExperienceYears: 6,
    matchedSkillLabel: 'CNC Operator',
    publishedAt: DateTime.utc(2026, 8, 9),
  ),
  JobSearchItem(
    jobId: 'mock-search-0003',
    title: 'Welder',
    city: 'Kota',
    state: 'Rajasthan',
    area: null,
    payMin: 16000,
    payMax: null,
    shift: 'night',
    minExperienceYears: 3,
    maxExperienceYears: null,
    matchedSkillLabel: 'Welder',
    publishedAt: DateTime.utc(2026, 8, 8),
  ),
  JobSearchItem(
    jobId: 'mock-search-0004',
    title: 'VMC Setter',
    city: 'Jaipur',
    state: 'Rajasthan',
    area: 'Vishwakarma',
    payMin: 24000,
    payMax: 36000,
    shift: 'day',
    minExperienceYears: 4,
    maxExperienceYears: 8,
    matchedSkillLabel: 'VMC Setter',
    publishedAt: DateTime.utc(2026, 8, 7),
  ),
  JobSearchItem(
    jobId: 'mock-search-0005',
    title: 'CNC Operator',
    city: 'Pune',
    state: 'Maharashtra',
    area: 'Chakan',
    payMin: 19000,
    payMax: 30000,
    shift: 'day',
    minExperienceYears: 1,
    maxExperienceYears: 5,
    matchedSkillLabel: 'CNC Operator',
    publishedAt: DateTime.utc(2026, 8, 6),
  ),
  JobSearchItem(
    jobId: 'mock-search-0006',
    title: 'Welder',
    city: 'Nashik',
    state: 'Maharashtra',
    area: null,
    payMin: 17000,
    payMax: 27000,
    shift: 'rotational',
    minExperienceYears: 2,
    maxExperienceYears: null,
    matchedSkillLabel: 'Welder',
    publishedAt: DateTime.utc(2026, 8, 5),
  ),
  JobSearchItem(
    jobId: 'mock-search-0007',
    title: 'Fitter',
    city: 'Pune',
    state: 'Maharashtra',
    area: 'Hinjewadi',
    payMin: 15000,
    payMax: 22000,
    shift: 'day',
    minExperienceYears: 0,
    maxExperienceYears: 3,
    matchedSkillLabel: 'Fitter',
    publishedAt: DateTime.utc(2026, 8, 4),
  ),
];

/// Canned FULL job details for mock mode (`GET /jobs/:jobId`, ADR-0024
/// addendum 2026-07-16), keyed by the [_cannedFeed] job ids.
///
/// PII-FREE AND FACELESS BY CONTRACT: NO company/employer name of any shape
/// (no "Pvt Ltd"-style strings), no phone, no email — only the worker-visible
/// fields the real route serves. Descriptions are generic Hinglish; every
/// requirement/benefit is a trade fact, never an identity.
///
/// Coverage is deliberately varied so the detail screen's "null hides the
/// row" rule is exercised in mock mode: 0001 is fully populated, 0003 has a
/// one-sided pay band and no benefits, and 0004 states nothing beyond the
/// feed's own facts (every optional row hidden).
const Map<String, JobDetail> _cannedJobDetails = <String, JobDetail>{
  'mock-job-0001': JobDetail(
    jobId: 'mock-job-0001',
    tradeKey: 'cnc_operator',
    title: 'CNC Operator',
    city: 'Pune',
    area: 'Chakan',
    payMin: 16000,
    payMax: 26000,
    minExperienceYears: 0,
    maxExperienceYears: 2,
    neededBy: 'immediate',
    shift: 'day',
    payType: 'in_hand',
    description:
        'CNC lathe par production ka kaam. Drawing padh kar job set karna, '
        'tool offset lagana aur first piece check karna hoga. Naye log bhi '
        'apply kar sakte hain — training milegi.',
    requirements: <String>['Fanuc control', 'ITI / Diploma', 'Drawing reading'],
    benefits: <String>['PF + ESI', 'Overtime pay', 'Canteen'],
  ),
  'mock-job-0002': JobDetail(
    jobId: 'mock-job-0002',
    tradeKey: 'vmc_setter',
    title: 'VMC Setter',
    city: 'Pune',
    area: 'Hinjewadi',
    payMin: 22000,
    payMax: 32000,
    minExperienceYears: 2,
    maxExperienceYears: 5,
    neededBy: 'soon',
    shift: 'rotational',
    payType: 'gross',
    description:
        'VMC machine par setting aur programming ka kaam. Fixture lagana, '
        'program prove-out karna aur quality maintain karna hoga.',
    requirements: <String>['VMC setting', 'Siemens control', 'GD&T basics'],
    benefits: <String>['PF + ESI', 'Bus facility'],
  ),
  'mock-job-0003': JobDetail(
    jobId: 'mock-job-0003',
    tradeKey: 'welder',
    title: 'Welder',
    city: 'Nashik',
    payMin: 18000,
    minExperienceYears: 5,
    neededBy: 'flexible',
    shift: 'night',
    description:
        'MIG welding ka experience chahiye. Structure fabrication ka kaam '
        'hai — safety gear diya jayega.',
    requirements: <String>['MIG welding'],
    // benefits deliberately null — the detail screen must HIDE the row.
  ),
  // Deliberately minimal: the employer stated nothing beyond the feed's own
  // facts, so EVERY optional detail row stays hidden (never fabricated).
  'mock-job-0004': JobDetail(
    jobId: 'mock-job-0004',
    tradeKey: 'fitter',
    title: 'Fitter',
    city: 'Aurangabad',
    area: 'Waluj',
  ),
};
