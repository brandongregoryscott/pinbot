# frozen_string_literal: true

class BattleStore
  def initialize
    @mutex = Mutex.new
    @next_id = 0
    @pins = {}
    @votes = {}
  end

  def start_battle(pin_a_message_id:, pin_a_channel_id:, pin_b_message_id:, pin_b_channel_id:, channel_id:, started_at:, ends_at:)
    @mutex.synchronize do
      return if @active

      a_id, b_id = [pin_a_message_id, pin_b_message_id].map(&:to_s)
      raise ArgumentError, 'battle pins must be distinct' if a_id == b_id

      remember_pin(a_id, pin_a_channel_id)
      remember_pin(b_id, pin_b_channel_id)
      @next_id += 1
      @active = {
        'id' => @next_id, 'pin_a_id' => a_id, 'pin_b_id' => b_id,
        'discord_channel_id' => channel_id.to_s, 'status' => 'active', 'is_draw' => 0,
        'started_at' => started_at, 'ends_at' => ends_at
      }
      @active.dup
    end
  end

  def attach_message(battle_id, discord_message_id)
    @mutex.synchronize do
      return unless current?(battle_id)

      @active['discord_battle_message_id'] = discord_message_id.to_s
      @active.dup
    end
  end

  def cancel_unposted_battle(battle_id)
    @mutex.synchronize do
      close('cancelled', Time.now) if current?(battle_id) && !@active['discord_battle_message_id']
    end
  end

  def cancel_battle(battle_id:, ended_at: Time.now)
    @mutex.synchronize do
      close('cancelled', ended_at) if current?(battle_id)
    end
  end

  def active_battle
    @mutex.synchronize { @active&.dup }
  end

  def active_battle_for_message(discord_message_id)
    @mutex.synchronize do
      @active.dup if @active && @active['discord_battle_message_id'] == discord_message_id.to_s
    end
  end

  def record_vote(battle_id:, discord_user_id:, pin_id:)
    @mutex.synchronize do
      return unless current?(battle_id) && @active.values_at('pin_a_id', 'pin_b_id').include?(pin_id)

      @votes[discord_user_id.to_s] = pin_id
      @votes.values.tally
    end
  end

  def remove_vote(battle_id:, discord_user_id:, pin_id:)
    @mutex.synchronize do
      return unless current?(battle_id)

      user_id = discord_user_id.to_s
      @votes.delete(user_id) if @votes[user_id] == pin_id
      @votes.values.tally
    end
  end

  def resolve(battle_id:, ended_at: Time.now, display_choice_pin_id: nil)
    @mutex.synchronize do
      return unless current?(battle_id)

      a_id, b_id = @active.values_at('pin_a_id', 'pin_b_id')
      counts = @votes.values.tally
      a_votes, b_votes = counts.values_at(a_id, b_id).map(&:to_i)
      if a_votes == b_votes
        @active.merge!('is_draw' => 1, 'display_choice_pin_id' => display_choice_pin_id)
      else
        winner, loser = a_votes > b_votes ? [a_id, b_id] : [b_id, a_id]
        @active['winner_pin_id'] = winner
        @pins[winner]['wins'] += 1
        @pins[loser]['losses'] += 1
      end
      close('completed', ended_at)
    end
  end

  def pin(pin_id)
    @mutex.synchronize { @pins[pin_id]&.dup }
  end

  private

  def current?(battle_id)
    @active && @active['id'] == battle_id
  end

  def close(status, ended_at)
    result = @active.merge('status' => status, 'ended_at' => ended_at, 'vote_counts' => @votes.values.tally)
    @active = nil
    @votes.clear
    result
  end

  def remember_pin(id, channel_id)
    pin = @pins[id] ||= { 'discord_message_id' => id, 'wins' => 0, 'losses' => 0 }
    pin['discord_channel_id'] = channel_id.to_s
  end
end
